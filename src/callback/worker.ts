import crypto from 'node:crypto';
import { resolveCoachingLanguage, type CoachingLanguageCode } from '../config/coachingLanguages.js';
import type { AppEnv } from '../config/env.js';
import type { PersonaId } from '../config/personas.js';
import type { LLMProvider } from '../llm/types.js';
import type { CallbackJob, StateStore } from '../store/types.js';
import type { OutboundDispatcher, SimEventBus } from '../twilio/client.js';
import { verifyGrammarQuestion } from './verifier.js';

export interface EnqueueCallbackInput {
  callerId: string;
  originCallSid: string;
  personaId: PersonaId;
  question: string;
  language: string;
  coachingLanguage?: CoachingLanguageCode;
  topic: string;
  callerUtterance: string;
}

export interface CallbackWorkerOptions {
  env: AppEnv;
  store: StateStore;
  llm: LLMProvider;
  dispatcher: OutboundDispatcher;
  simBus: SimEventBus;
  originEndFallbackMs?: number;
  logger?: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };
}

/**
 * Resilient async callback worker implementing:
 *   QUEUED -> RESEARCHING -> READY_TO_CALL -> DIALING -> DELIVERED
 *                                    \-> RETRY_SCHEDULED -> DIALING ... -> FAILED
 *
 * Guarantees:
 * - Research starts immediately in the background while the Call Back Script is still playing.
 * - Outbound dial countdown starts ONLY after confirmOriginCallEnded() (or safety fallback cap)
 *   so the callback never rings while the caller is still on the first line.
 * - Atomic Redis/memory lock prevents duplicate outbound dials across retries or restarts.
 * - On retry exhaustion or drop, verifiedAnswer stays linked on CallerProfile.pendingCallbackJobId
 *   so manual redial immediately delivers it.
 */
export class CallbackWorker {
  private env: AppEnv;
  private store: StateStore;
  private llm: LLMProvider;
  private dispatcher: OutboundDispatcher;
  private simBus: SimEventBus;
  private originEndFallbackMs: number;
  private logger: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };

  private dialTimers = new Map<string, NodeJS.Timeout>();
  private fallbackTimers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(opts: CallbackWorkerOptions) {
    this.env = opts.env;
    this.store = opts.store;
    this.llm = opts.llm;
    this.dispatcher = opts.dispatcher;
    this.simBus = opts.simBus;
    this.originEndFallbackMs = opts.originEndFallbackMs ?? 15000;
    this.logger = opts.logger ?? console;
  }

  async enqueue(input: EnqueueCallbackInput): Promise<CallbackJob> {
    const now = new Date().toISOString();
    const job: CallbackJob = {
      jobId: `cb_${crypto.randomBytes(6).toString('hex')}`,
      callerId: input.callerId,
      originCallSid: input.originCallSid,
      personaId: input.personaId,
      question: input.question,
      language: input.language,
      coachingLanguage: input.coachingLanguage,
      topic: input.topic,
      callerUtterance: input.callerUtterance,
      status: 'QUEUED',
      attempts: 0,
      maxRetries: this.env.CALLBACK_MAX_RETRIES,
      originCallEnded: false,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.saveCallbackJob(job);

    // Link job on caller profile immediately so even manual redial finds it
    const existingProfile = await this.store.getProfile(input.callerId);
    await this.store.saveProfile({
      callerId: input.callerId,
      lastPersonaId: existingProfile?.lastPersonaId ?? input.personaId,
      totalCalls: existingProfile?.totalCalls ?? 1,
      rollingSummary: existingProfile?.rollingSummary,
      recentCorrections: existingProfile?.recentCorrections ?? [],
      masteredPhrases: existingProfile?.masteredPhrases ?? [],
      pendingCallbackJobId: job.jobId,
      updatedAt: now,
    });

    this.emitStatus(job, 'Queued for verification');

    // Start async research immediately while the Call Back Script is spoken
    void this.researchJob(job.jobId);

    // Safety fallback if /twiml/action or WS close never arrives
    const fallbackTimer = setTimeout(() => {
      this.fallbackTimers.delete(job.jobId);
      void this.confirmOriginCallEnded(job.jobId);
    }, this.originEndFallbackMs);
    fallbackTimer.unref?.();
    this.fallbackTimers.set(job.jobId, fallbackTimer);

    return job;
  }

  private async researchJob(jobId: string): Promise<void> {
    if (this.stopped) return;
    const job = await this.store.getCallbackJob(jobId);
    if (!job || job.status === 'DELIVERED' || job.status === 'FAILED') return;

    job.status = 'RESEARCHING';
    job.updatedAt = new Date().toISOString();
    await this.store.saveCallbackJob(job);
    this.emitStatus(job, 'Verifying grammar rule');

    try {
      const coachDef = resolveCoachingLanguage(job.coachingLanguage);
      const coachingLabel = coachDef.code === 'en-US' ? 'en-US' : `${coachDef.name} (${coachDef.code})`;
      const verified = await verifyGrammarQuestion(this.llm, {
        question: job.question,
        language: job.language,
        coachingLanguage: coachingLabel,
        topic: job.topic,
        callerUtterance: job.callerUtterance,
      });

      if (this.stopped) return;
      const latest = (await this.store.getCallbackJob(jobId)) ?? job;
      if (latest.status === 'DELIVERED' || latest.status === 'FAILED') return;

      latest.verifiedAnswer = verified;
      latest.status = 'READY_TO_CALL';
      latest.updatedAt = new Date().toISOString();
      await this.store.saveCallbackJob(latest);
      this.emitStatus(latest, `Verified: ${verified.ruleSummary}`);

      if (latest.originCallEnded) {
        this.scheduleDial(latest.jobId, this.computeRemainingDelayMs(latest));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Callback verification failed for ${jobId}: ${msg}`);
      const latest = await this.store.getCallbackJob(jobId);
      if (latest && latest.status !== 'DELIVERED') {
        latest.lastError = msg;
        latest.status = 'READY_TO_CALL';
        latest.verifiedAnswer = {
          ruleSummary: latest.topic,
          spokenExplanationEn: `I checked on ${latest.topic}. Because my verifier hit a temporary error, I want to be honest rather than guess—let us review the standard pattern together.`,
          targetExample: '',
          secondExample: '',
          commonMistake: 'Temporary verification issue; ask again anytime for a full breakdown.',
          sources: ['fallback'],
        };
        latest.updatedAt = new Date().toISOString();
        await this.store.saveCallbackJob(latest);
        if (latest.originCallEnded) {
          this.scheduleDial(latest.jobId, this.computeRemainingDelayMs(latest));
        }
      }
    }
  }

  async confirmOriginCallEnded(jobId: string): Promise<void> {
    if (this.stopped) return;
    const fb = this.fallbackTimers.get(jobId);
    if (fb) {
      clearTimeout(fb);
      this.fallbackTimers.delete(jobId);
    }

    const job = await this.store.getCallbackJob(jobId);
    if (!job || job.status === 'DELIVERED' || job.status === 'FAILED') return;

    if (!job.originCallEnded) {
      job.originCallEnded = true;
      job.nextDialAt = Date.now() + this.env.CALLBACK_DELAY_SECONDS * 1000;
      job.updatedAt = new Date().toISOString();
      await this.store.saveCallbackJob(job);
      this.emitStatus(job, `Origin call ended; dialing in ${this.env.CALLBACK_DELAY_SECONDS}s`);
    }

    if (job.status === 'READY_TO_CALL') {
      this.scheduleDial(job.jobId, this.computeRemainingDelayMs(job));
    }
  }

  private computeRemainingDelayMs(job: CallbackJob): number {
    if (!job.nextDialAt) return this.env.CALLBACK_DELAY_SECONDS * 1000;
    return Math.max(0, job.nextDialAt - Date.now());
  }

  private scheduleDial(jobId: string, delayMs: number): void {
    if (this.stopped) return;
    const existing = this.dialTimers.get(jobId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.dialTimers.delete(jobId);
      void this.attemptDial(jobId);
    }, delayMs);
    timer.unref?.();
    this.dialTimers.set(jobId, timer);
  }

  async attemptDial(jobId: string): Promise<boolean> {
    if (this.stopped) return false;

    const locked = await this.store.acquireCallbackLock(jobId, 60);
    if (!locked) {
      this.logger.info(`Skipping duplicate dial attempt for ${jobId} (lock held)`);
      return false;
    }

    try {
      const job = await this.store.getCallbackJob(jobId);
      if (!job) return false;
      if (job.status === 'DELIVERED' || job.status === 'FAILED' || job.status === 'DIALING') {
        return false;
      }
      if (!job.verifiedAnswer) {
        // Still researching; let researchJob trigger scheduleDial when complete
        return false;
      }

      job.status = 'DIALING';
      job.attempts += 1;
      job.updatedAt = new Date().toISOString();
      await this.store.saveCallbackJob(job);

      const base = this.env.PUBLIC_BASE_URL ?? `http://localhost:${this.env.PORT}`;
      const result = await this.dispatcher.placeOutboundCall({
        to: job.callerId,
        url: `${base}/twiml/callback?jobId=${encodeURIComponent(job.jobId)}`,
        statusCallback: `${base}/twiml/status?jobId=${encodeURIComponent(job.jobId)}`,
        timeLimitSeconds: this.env.OUTBOUND_CALL_TIME_LIMIT_SECONDS,
        simMeta: {
          jobId: job.jobId,
          personaId: job.personaId,
          topic: job.topic,
          ruleSummary: job.verifiedAnswer.ruleSummary,
        },
      });

      job.outboundCallSid = result.callSid;
      job.updatedAt = new Date().toISOString();
      await this.store.saveCallbackJob(job);
      this.emitStatus(job, `Outbound call placed (${result.mode}: ${result.callSid})`);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Outbound dial failed for ${jobId}: ${msg}`);
      await this.scheduleRetryOrFail(jobId, msg);
      return false;
    } finally {
      await this.store.releaseCallbackLock(jobId);
    }
  }

  async handleCallStatus(jobId: string, callStatus: string): Promise<void> {
    const normalized = callStatus.toLowerCase();
    if (['busy', 'no-answer', 'failed', 'canceled'].includes(normalized)) {
      await this.scheduleRetryOrFail(jobId, `Twilio call status: ${normalized}`);
    } else if (normalized === 'completed') {
      const job = await this.store.getCallbackJob(jobId);
      if (job && job.status !== 'DELIVERED' && job.status !== 'FAILED') {
        await this.scheduleRetryOrFail(jobId, 'Call completed before answer was delivered');
      }
    }
  }

  async scheduleRetryOrFail(jobId: string, reason: string): Promise<void> {
    const job = await this.store.getCallbackJob(jobId);
    if (!job || job.status === 'DELIVERED') return;

    job.lastError = reason;
    job.updatedAt = new Date().toISOString();

    if (job.attempts < job.maxRetries) {
      const backoffSec = this.env.CALLBACK_RETRY_BASE_SECONDS * Math.pow(2, Math.max(0, job.attempts - 1));
      job.status = 'RETRY_SCHEDULED';
      job.nextDialAt = Date.now() + backoffSec * 1000;
      await this.store.saveCallbackJob(job);
      this.emitStatus(job, `Retry scheduled in ${backoffSec}s (${reason})`);
      this.scheduleDial(job.jobId, backoffSec * 1000);
    } else {
      job.status = 'FAILED';
      await this.store.saveCallbackJob(job);
      // Keep profile.pendingCallbackJobId intact so next manual inbound call delivers the answer!
      this.emitStatus(job, `Max retries reached; saved for next inbound call (${reason})`);
    }
  }

  async markDelivered(jobId: string): Promise<void> {
    const job = await this.store.getCallbackJob(jobId);
    if (!job) return;

    const timer = this.dialTimers.get(jobId);
    if (timer) {
      clearTimeout(timer);
      this.dialTimers.delete(jobId);
    }
    const fb = this.fallbackTimers.get(jobId);
    if (fb) {
      clearTimeout(fb);
      this.fallbackTimers.delete(jobId);
    }

    job.status = 'DELIVERED';
    job.updatedAt = new Date().toISOString();
    await this.store.saveCallbackJob(job);

    const profile = await this.store.getProfile(job.callerId);
    if (profile && profile.pendingCallbackJobId === jobId) {
      profile.pendingCallbackJobId = undefined;
      profile.updatedAt = new Date().toISOString();
      await this.store.saveProfile(profile);
    }

    this.emitStatus(job, 'Verified answer delivered to caller');
  }

  async recoverPendingJobs(): Promise<void> {
    if (this.stopped) return;
    const pending = await this.store.listPendingCallbacks();
    for (const job of pending) {
      if (job.status === 'QUEUED' || job.status === 'RESEARCHING') {
        void this.researchJob(job.jobId);
      } else if (job.status === 'READY_TO_CALL' || job.status === 'RETRY_SCHEDULED') {
        if (job.originCallEnded) {
          this.scheduleDial(job.jobId, this.computeRemainingDelayMs(job));
        }
      } else if (job.status === 'DIALING') {
        // Recover stuck DIALING jobs after restart
        await this.scheduleRetryOrFail(job.jobId, 'Recovered after server restart');
      }
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.dialTimers.values()) clearTimeout(t);
    for (const t of this.fallbackTimers.values()) clearTimeout(t);
    this.dialTimers.clear();
    this.fallbackTimers.clear();
  }

  private emitStatus(job: CallbackJob, detail: string): void {
    this.simBus.publish({
      type: 'callback_status',
      jobId: job.jobId,
      callerId: job.callerId,
      status: job.status,
      attempts: job.attempts,
      detail,
      timestamp: new Date().toISOString(),
    });
  }
}
