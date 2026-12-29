import type { FastifyInstance } from 'fastify';
import type WebSocket from 'ws';
import {
  isValidCoachingLanguage,
  resolveCoachingLanguage,
} from '../config/coachingLanguages.js';
import type { AppEnv } from '../config/env.js';
import type { PersonaDefinition, PersonaId, TargetLanguageFamily, TtsProvider } from '../config/personas.js';
import {
  buildLobbySystemPrompt,
  buildPersonaSystemPrompt,
} from '../config/personas.js';
import { parseDtmfDigit } from '../fsm/dtmfRouter.js';
import {
  buildLobbyConfigMessage,
  buildPersonaConfigMessage,
  normalizeCanonicalUserPhone,
  SessionFSM,
} from '../fsm/sessionFsm.js';
import { checkScriptCompliance } from '../fsm/telemetry.js';
import { sanitizeForTts } from '../llm/sanitizer.js';
import { SegmentStreamParser, type SegmentLang } from '../llm/segmentParser.js';
import type { ChatMessage, LLMProvider } from '../llm/types.js';
import type { CallbackJob, CallerProfile, CorrectionRecord, StateStore } from '../store/types.js';
import type { CallbackWorker } from '../callback/worker.js';
import type { SimEventBus } from '../twilio/client.js';
import { validateTwilioWsSignature } from '../twilio/signature.js';

export interface WsRouteDeps {
  env: AppEnv;
  personas: Record<PersonaId, PersonaDefinition>;
  store: StateStore;
  llm: LLMProvider;
  worker: CallbackWorker;
  simBus: SimEventBus;
}

interface IncomingSetup {
  type: 'setup';
  sessionId?: string;
  callSid?: string;
  from?: string;
  to?: string;
  direction?: string;
  connectionType?: 'initial' | 'reconnect';
  reconnectAttempt?: number;
  customParameters?: Record<string, string | undefined>;
}

interface IncomingPrompt {
  type: 'prompt';
  voicePrompt?: string;
  lang?: string;
  last?: boolean;
  turnState?: string;
}

interface IncomingDtmf {
  type: 'dtmf';
  digit?: string;
}

interface IncomingInterrupt {
  type: 'interrupt';
  utteranceUntilInterrupt?: string;
  durationUntilInterruptMs?: number;
}

interface IncomingInfo {
  type: 'info';
  name?: string;
  value?: unknown;
}

interface IncomingError {
  type: 'error';
  description?: string;
  code?: string | number;
}

type IncomingMessage =
  | IncomingSetup
  | IncomingPrompt
  | IncomingDtmf
  | IncomingInterrupt
  | IncomingInfo
  | IncomingError
  | { type: string; [key: string]: unknown };

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function normalizeProviderName(val: unknown): TtsProvider | null {
  if (typeof val !== 'string') return null;
  const lower = val.toLowerCase();
  if (lower === 'elevenlabs') return 'ElevenLabs';
  if (lower === 'google') return 'Google';
  if (lower === 'amazon') return 'Amazon';
  return null;
}

type CallbackLanguage = 'Japanese' | 'Spanish' | 'Mandarin Chinese' | 'General';

const CALLBACK_LANGUAGE_TO_FAMILY: Partial<Record<CallbackLanguage, TargetLanguageFamily>> = {
  Japanese: 'ja',
  Spanish: 'es',
  'Mandarin Chinese': 'zh',
};

const CALLBACK_LANGUAGE_DEFAULT_PERSONA: Partial<Record<CallbackLanguage, PersonaId>> = {
  Japanese: 'ja_standard',
  Spanish: 'es_socio',
  'Mandarin Chinese': 'zh_pro',
};

export function resolveCallbackPersonaId(
  activePersonaId: 'LOBBY' | PersonaId,
  language: CallbackLanguage,
  personas: Record<PersonaId, PersonaDefinition>,
): PersonaId {
  if (activePersonaId !== 'LOBBY') {
    const activePersona = personas[activePersonaId];
    if (activePersona) {
      if (language === 'General') {
        return activePersonaId;
      }
      const expectedFamily = CALLBACK_LANGUAGE_TO_FAMILY[language];
      if (expectedFamily && activePersona.languageFamily === expectedFamily) {
        return activePersonaId;
      }
    }
  }

  return (
    CALLBACK_LANGUAGE_DEFAULT_PERSONA[language] ??
    (activePersonaId !== 'LOBBY' && personas[activePersonaId] ? activePersonaId : 'ja_standard')
  );
}

export async function registerWsRoutes(
  app: FastifyInstance,
  deps: WsRouteDeps,
): Promise<void> {
  const { env, personas, store, llm, worker, simBus } = deps;

  app.get('/ws', { websocket: true }, (socket, req) => {
    if (!validateTwilioWsSignature(env, req)) {
      socket.close(1008, 'Invalid Twilio signature');
      return;
    }

    let fsm: SessionFSM | null = null;
    let setupPromise: Promise<void> | null = null;
    let profile: CallerProfile | null = null;
    let history: ChatMessage[] = [];
    let currentAbort: AbortController | null = null;

    let turnCount = 0;
    let consecutiveTtsErrors = 0;
    let llmDone = true;
    let agentIsSpeaking = false;
    let pendingHandoffEnd: {
      jobId: string;
      sawSpeakingOn: boolean;
      fallbackTimer: NodeJS.Timeout | null;
      tailTimer: NodeJS.Timeout | null;
    } | null = null;
    let silenceTimer: NodeJS.Timeout | null = null;
    let silenceNudgeSentForTurn = false;
    let closed = false;

    const clearSilenceTimer = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
    };

    const clearCallbackTimers = () => {
      if (pendingHandoffEnd?.fallbackTimer) clearTimeout(pendingHandoffEnd.fallbackTimer);
      if (pendingHandoffEnd?.tailTimer) clearTimeout(pendingHandoffEnd.tailTimer);
    };

    const emitTelemetry = (event: string, data: Record<string, unknown>) => {
      if (!fsm) return;
      simBus.publish({
        type: 'telemetry',
        callSid: fsm.callSid,
        callerId: fsm.userPhone,
        event,
        data,
        timestamp: new Date().toISOString(),
      });
    };

    const sendSegmentedReply = (
      text: string,
      lang: SegmentLang,
      opts: { interruptible?: boolean } = {},
    ) => {
      if (!fsm) return;
      const sanitized = sanitizeForTts(text, {
        ttsProvider: fsm.activeTtsProvider,
        elevenLabsModel: env.ELEVENLABS_MODEL,
      });
      if (!sanitized) return;

      const msg: Record<string, unknown> = {
        type: 'text',
        token: sanitized,
        last: true,
      };
      if (lang === 'en-US') {
        msg.lang = fsm.coachingLanguage;
      }
      if (opts.interruptible !== undefined) {
        msg.interruptible = opts.interruptible;
      }
      safeSend(socket, msg);
    };

    const armSilenceTimerIfReady = () => {
      clearSilenceTimer();
      if (!fsm || closed || silenceNudgeSentForTurn || !llmDone || agentIsSpeaking || fsm.state === 'CALLBACK_CLOSING' || fsm.state === 'ENDED') {
        return;
      }
      silenceTimer = setTimeout(() => {
        silenceTimer = null;
        if (!fsm || closed || silenceNudgeSentForTurn || fsm.state === 'CALLBACK_CLOSING' || fsm.state === 'ENDED') return;
        silenceNudgeSentForTurn = true;
        const activePersona = fsm.getActivePersona();
        const phrases = resolveCoachingLanguage(fsm.coachingLanguage).uiPhrases;
        if (!activePersona) {
          sendSegmentedReply(phrases.silenceNudgeLobby, 'en-US');
        } else {
          sendSegmentedReply(phrases.silenceNudgePersona, 'en-US');
        }
        emitTelemetry('silence_nudge', { personaId: fsm.activePersonaId });
      }, env.SILENCE_NUDGE_MS);
      silenceTimer.unref?.();
    };

    const fireCallbackEnd = () => {
      if (!fsm || !pendingHandoffEnd || closed) return;
      const jobId = pendingHandoffEnd.jobId;
      clearCallbackTimers();
      pendingHandoffEnd = null;
      safeSend(socket, {
        type: 'end',
        handoffData: JSON.stringify({
          reasonCode: 'async_callback',
          jobId,
        }),
      });
      emitTelemetry('callback_end_sent', { jobId });
      void worker.confirmOriginCallEnded(jobId);
    };

    const persistSnapshot = async () => {
      if (!fsm) return;
      await store.saveSession(fsm.toSnapshot());
    };

    const ensureProfile = async (userPhone: string): Promise<CallerProfile> => {
      const existing = await store.getProfile(userPhone);
      if (existing) {
        existing.totalCalls += 1;
        existing.updatedAt = new Date().toISOString();
        await store.saveProfile(existing);
        return existing;
      }
      const created: CallerProfile = {
        callerId: userPhone,
        totalCalls: 1,
        recentCorrections: [],
        masteredPhrases: [],
        updatedAt: new Date().toISOString(),
      };
      await store.saveProfile(created);
      return created;
    };

    const saveCorrection = async (corr: { heard: string; corrected: string; rule: string }) => {
      if (!fsm || !profile) return;
      const persona = fsm.getActivePersona();
      if (!persona) return;
      const record: CorrectionRecord = {
        heard: corr.heard,
        corrected: corr.corrected,
        rule: corr.rule,
        language: persona.languageName,
        personaId: persona.id,
        timestamp: new Date().toISOString(),
      };
      profile.recentCorrections = [...profile.recentCorrections, record].slice(-10);
      profile.updatedAt = new Date().toISOString();
      await store.saveProfile(profile);
      emitTelemetry('correction_recorded', { ...record });
    };

    const deliverCallbackJob = async (job: CallbackJob) => {
      if (!fsm || !job.verifiedAnswer) return;
      const { persona, configMessage } = fsm.enterCallbackDelivery(job.personaId, job.jobId);
      safeSend(socket, configMessage as unknown as Record<string, unknown>);
      await persistSnapshot();

      const ans = job.verifiedAnswer;
      llmDone = false;
      sendSegmentedReply(`Here is what I verified about ${ans.ruleSummary}: ${ans.spokenExplanationEn}`, 'en-US');
      if (ans.targetExample) {
        sendSegmentedReply(`[slowly] ${ans.targetExample}`, 'target');
        fsm.lastTargetPhrase = ans.targetExample;
      }
      if (ans.secondExample) {
        sendSegmentedReply(`[slowly] ${ans.secondExample}`, 'target');
      }
      sendSegmentedReply(
        `Common pitfall to watch out for: ${ans.commonMistake} Now let us jump right back into practicing with ${persona.name}!`,
        'en-US',
      );
      llmDone = true;

      await worker.markDelivered(job.jobId);
      fsm.completeCallbackDelivery();
      if (profile) {
        profile.pendingCallbackJobId = undefined;
        profile.lastPersonaId = persona.id;
        profile.updatedAt = new Date().toISOString();
        await store.saveProfile(profile);
      }
      await persistSnapshot();
      emitTelemetry('callback_delivered', { jobId: job.jobId, personaId: persona.id });
    };

    const switchToPersona = async (personaId: PersonaId, announce: boolean) => {
      if (!fsm) return;
      const previousPersonaId = fsm.activePersonaId;
      const { persona, configMessage } = fsm.transitionToPersona(personaId);
      safeSend(socket, configMessage as unknown as Record<string, unknown>);

      // Reset active turn history when switching to a different persona so prior-language turns never leak or confuse the model
      if (previousPersonaId !== personaId) {
        history = [];
      }

      if (profile) {
        profile.lastPersonaId = personaId;
        profile.updatedAt = new Date().toISOString();
        await store.saveProfile(profile);
      }
      await persistSnapshot();
      emitTelemetry('persona_switched', {
        personaId,
        name: persona.name,
        languageName: persona.languageName,
        registerLabel: persona.registerLabel,
        ttsLanguage: persona.ttsLanguage,
        coachingLanguage: fsm.coachingLanguage,
        transcriptionLanguage: persona.transcriptionLanguage,
        speechModel: persona.speechModel,
        ttsProvider: fsm.activeTtsProvider,
        turnDetection: persona.turnDetection,
      });

      if (announce) {
        const coachLang = resolveCoachingLanguage(fsm.coachingLanguage);
        const sameAsTarget = coachLang.code.split('-')[0].toLowerCase() === persona.languageFamily;
        const coachEntrance =
          coachLang.code === 'en-US'
            ? persona.entranceLineEn
            : sameAsTarget
              ? null
              : coachLang.buildEntranceCoachingLine(persona.name, persona.languageName);

        sendSegmentedReply(persona.entranceLineTarget, 'target');
        if (coachEntrance) {
          sendSegmentedReply(coachEntrance, 'en-US');
        }
        const announcedContent = [persona.entranceLineTarget, coachEntrance]
          .filter((part): part is string => Boolean(part && part.trim().length > 0))
          .join(' ');
        if (announcedContent) {
          history.push({ role: 'assistant', content: announcedContent });
          history = history.slice(-20);
        }
        fsm.lastTargetPhrase = persona.entranceLineTarget;
        await persistSnapshot();
      }
    };

    const abortActiveTurn = () => {
      if (currentAbort) {
        currentAbort.abort();
        currentAbort = null;
      }
      if (fsm) {
        fsm.nextGeneration();
      }
      llmDone = true;
    };

    const handleUserTurn = async (voicePrompt: string) => {
      if (!fsm || fsm.state === 'CALLBACK_CLOSING' || fsm.state === 'ENDED') return;
      const promptText = voicePrompt.trim();
      if (!promptText) return;

      clearSilenceTimer();
      abortActiveTurn();

      const myGen = fsm.nextGeneration();
      const abortCtrl = new AbortController();
      currentAbort = abortCtrl;
      llmDone = false;
      turnCount += 1;
      const startedAt = Date.now();
      let firstTokenMs: number | null = null;

      const userRecord: ChatMessage = { role: 'user', content: promptText };
      history.push(userRecord);
      history = history.slice(-20);
      await store.appendHistory(fsm.userPhone, {
        role: 'user',
        content: promptText,
        personaId: fsm.activePersonaId,
        timestamp: new Date().toISOString(),
      });

      const wasEnglishTurn = fsm.englishQuestionMode;
      const activePersona = fsm.getActivePersona();

      const promptCtx = {
        appName: env.APP_NAME,
        isReturningCaller: Boolean(profile && profile.totalCalls > 1),
        coachingLanguage: fsm.coachingLanguage,
        rollingSummary: profile?.rollingSummary,
        lastPersonaId: profile?.lastPersonaId,
        recentCorrections: profile?.recentCorrections,
      };

      const systemPrompt = activePersona
        ? buildPersonaSystemPrompt(activePersona, promptCtx)
        : buildLobbySystemPrompt(promptCtx);

      const defaultLang: SegmentLang = activePersona ? 'target' : 'en-US';
      const parser = new SegmentStreamParser(defaultLang);

      let segmentOpen = false;
      let segmentFirstToken = true;
      let currentSegLang: SegmentLang = defaultLang;
      let fullSpokenAssistant = '';
      let targetOnlyText = '';
      let switchedOrCallback = false;

      const closeSegmentIfOpen = () => {
        if (segmentOpen) {
          safeSend(socket, { type: 'text', token: '', last: true });
          segmentOpen = false;
          segmentFirstToken = true;
        }
      };

      const processParserEvents = async (events: ReturnType<SegmentStreamParser['push']>) => {
        for (const ev of events) {
          if (!fsm || !fsm.isCurrentGeneration(myGen)) return;

          if (ev.type === 'correction') {
            await saveCorrection(ev);
            continue;
          }

          if (ev.type === 'segment_start') {
            closeSegmentIfOpen();
            segmentOpen = true;
            segmentFirstToken = true;
            currentSegLang = ev.lang;
            continue;
          }

          if (ev.type === 'token') {
            const sanitized = sanitizeForTts(ev.text, {
              ttsProvider: fsm.activeTtsProvider,
              elevenLabsModel: env.ELEVENLABS_MODEL,
            });
            if (!sanitized) continue;

            if (firstTokenMs === null) {
              firstTokenMs = Date.now() - startedAt;
              emitTelemetry('ttft', { ttftMs: firstTokenMs, personaId: fsm.activePersonaId });
            }

            const msg: Record<string, unknown> = {
              type: 'text',
              token: sanitized,
              last: false,
            };
            if (segmentFirstToken && currentSegLang === 'en-US') {
              msg.lang = fsm.coachingLanguage;
            }
            segmentFirstToken = false;
            safeSend(socket, msg);

            fullSpokenAssistant += sanitized;
            if (currentSegLang === 'target') {
              targetOnlyText += sanitized;
            }
            continue;
          }

          if (ev.type === 'segment_end') {
            closeSegmentIfOpen();
          }
        }
      };

      const runStreamPass = async (disableSwitchTool: boolean): Promise<'ok' | 'retry_no_switch' | 'aborted'> => {
        for await (const ev of llm.streamTurn({
          systemPrompt,
          messages: history,
          activePersonaId: fsm!.activePersonaId,
          signal: abortCtrl.signal,
          isEnglishQuestionTurn: wasEnglishTurn,
          disableSwitchTool,
        })) {
          if (!fsm || !fsm.isCurrentGeneration(myGen) || abortCtrl.signal.aborted) {
            closeSegmentIfOpen();
            return 'aborted';
          }

          if (ev.type === 'token') {
            const parsed = parser.push(ev.text);
            await processParserEvents(parsed);
          } else if (ev.type === 'tool_call') {
            // Flush any buffered text and strictly close any open segment BEFORE sending config/end!
            await processParserEvents(parser.flush());
            closeSegmentIfOpen();

            if (ev.name === 'switch_persona') {
              if (ev.args.personaId === fsm.activePersonaId) {
                emitTelemetry('ignored_redundant_switch', {
                  personaId: ev.args.personaId,
                  disableSwitchTool,
                });
                if (!disableSwitchTool) {
                  return 'retry_no_switch';
                }
                continue;
              }
              switchedOrCallback = true;
              await switchToPersona(ev.args.personaId, true);
              break;
            }

            if (ev.name === 'trigger_verified_callback') {
              switchedOrCallback = true;
              const targetPersonaId = resolveCallbackPersonaId(
                fsm.activePersonaId,
                ev.args.language,
                personas,
              );

              const job = await worker.enqueue({
                callerId: fsm.userPhone,
                originCallSid: fsm.callSid,
                personaId: targetPersonaId,
                question: ev.args.question,
                language: ev.args.language,
                coachingLanguage: fsm.coachingLanguage,
                topic: ev.args.topic,
                callerUtterance: ev.args.callerUtterance || promptText,
              });

              fsm.enterCallbackClosing(job.jobId);
              await persistSnapshot();

              const script = resolveCoachingLanguage(fsm.coachingLanguage).uiPhrases.callbackClosing(
                env.CALLBACK_DELAY_SECONDS,
              );
              sendSegmentedReply(script, 'en-US', { interruptible: false });

              // Correlated hangup: wait for agentSpeaking on->off + 400ms tail, capped by char-length safety timer
              const safetyMs = Math.max(3500, script.length * 95);
              const fallbackTimer = setTimeout(() => {
                fireCallbackEnd();
              }, safetyMs);
              fallbackTimer.unref?.();

              pendingHandoffEnd = {
                jobId: job.jobId,
                sawSpeakingOn: false,
                fallbackTimer,
                tailTimer: null,
              };
              emitTelemetry('callback_triggered', { jobId: job.jobId, topic: job.topic });
              break;
            }
          }
        }
        return 'ok';
      };

      try {
        const firstPass = await runStreamPass(false);
        if (firstPass === 'aborted') return;
        if (firstPass === 'retry_no_switch') {
          await runStreamPass(true);
        }

        if (!switchedOrCallback) {
          await processParserEvents(parser.flush());
          closeSegmentIfOpen();
        }

        if (!fsm.isCurrentGeneration(myGen)) return;

        // Restore STT language if caller used the 1-turn English button (0)
        if (wasEnglishTurn && fsm.state === 'ACTIVE_PERSONA') {
          const restoreCfg = fsm.setEnglishQuestionMode(false);
          if (restoreCfg) {
            safeSend(socket, restoreCfg as unknown as Record<string, unknown>);
            emitTelemetry('english_turn_restored', {
              transcriptionLanguage: restoreCfg.session.transcriptionLanguage,
            });
          }
        }

        if (fullSpokenAssistant.trim().length > 0) {
          history.push({ role: 'assistant', content: fullSpokenAssistant });
          history = history.slice(-20);
          await store.appendHistory(fsm.userPhone, {
            role: 'assistant',
            content: fullSpokenAssistant,
            personaId: fsm.activePersonaId,
            timestamp: new Date().toISOString(),
          });

          if (targetOnlyText.trim().length > 0 && activePersona && !switchedOrCallback) {
            fsm.lastTargetPhrase = targetOnlyText.trim();
            const compliance = checkScriptCompliance(activePersona, targetOnlyText);
            emitTelemetry('script_compliance', {
              personaId: activePersona.id,
              ...compliance,
            });
          }
        }

        await persistSnapshot();
      } catch (err) {
        if (abortCtrl.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        app.log.error(`LLM turn error: ${message}`);
        closeSegmentIfOpen();
        const phrases = resolveCoachingLanguage(fsm?.coachingLanguage).uiPhrases;
        sendSegmentedReply(phrases.turnSnag, 'en-US');
      } finally {
        if (currentAbort === abortCtrl) {
          currentAbort = null;
        }
        llmDone = true;
        armSilenceTimerIfReady();
      }
    };

    socket.on('message', async (rawData) => {
      let msg: IncomingMessage;
      try {
        msg = JSON.parse(rawData.toString()) as IncomingMessage;
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        const setup = msg as IncomingSetup;
        setupPromise = (async () => {
          const custom = setup.customParameters ?? {};
          const callSid = setup.callSid ?? `CA_${Date.now()}`;
          const sessionId = setup.sessionId ?? `VX_${Date.now()}`;
          const userPhone = normalizeCanonicalUserPhone({
            direction: setup.direction,
            from: setup.from,
            to: setup.to,
            customUserPhone: custom.userPhone,
          });

          const resumeSid = custom.resumeSessionId || (setup.connectionType === 'reconnect' ? callSid : undefined);
          const existingSnap = resumeSid ? await store.getSession(resumeSid) : null;

          if (existingSnap) {
            fsm = SessionFSM.fromSnapshot(existingSnap, personas, env);
            fsm.callSid = callSid;
            fsm.sessionId = sessionId;
            if (custom.ttsProvider) {
              const normalized = normalizeProviderName(custom.ttsProvider);
              if (normalized) fsm.setActiveTtsProvider(normalized);
            }
            profile = await store.getProfile(userPhone);
            const storedHist = await store.getHistory(userPhone);
            history = storedHist.map((h) => ({ role: h.role, content: h.content }));
            emitTelemetry('session_reconnected', { connectionType: setup.connectionType, activePersonaId: fsm.activePersonaId });
            if (fsm.activePersonaId !== 'LOBBY') {
              safeSend(socket, buildPersonaConfigMessage(personas[fsm.activePersonaId], fsm.activeTtsProvider) as unknown as Record<string, unknown>);
            }
            return;
          }

          const startPersonaParam = custom.startingPersonaId as ('LOBBY' | PersonaId | undefined);
          profile = await ensureProfile(userPhone);
          const requestedCoachLang = custom.coachingLanguage
            ? resolveCoachingLanguage(custom.coachingLanguage).code
            : undefined;
          const initialCoachingLanguage = requestedCoachLang ?? profile.coachingLanguage ?? 'en-US';
          if (requestedCoachLang && profile.coachingLanguage !== requestedCoachLang) {
            profile.coachingLanguage = requestedCoachLang;
            profile.updatedAt = new Date().toISOString();
            await store.saveProfile(profile);
          }

          const storedHist = await store.getHistory(userPhone);
          history = storedHist.map((h) => ({ role: h.role, content: h.content }));

          const initialPersona: 'LOBBY' | PersonaId =
            startPersonaParam && (startPersonaParam === 'LOBBY' || Boolean(personas[startPersonaParam]))
              ? startPersonaParam
              : profile.lastPersonaId ?? 'LOBBY';

          const initialTts = normalizeProviderName(custom.ttsProvider) ?? env.TTS_PRIMARY_PROVIDER;

          fsm = new SessionFSM({
            callSid,
            sessionId,
            userPhone,
            personas,
            env,
            initialPersonaId: initialPersona,
            initialTtsProvider: initialTts,
            initialCoachingLanguage,
          });
          await persistSnapshot();

          emitTelemetry('session_started', {
            userPhone,
            totalCalls: profile.totalCalls,
            initialPersona,
            activePersonaId: fsm.activePersonaId,
            coachingLanguage: fsm.coachingLanguage,
            ttsProvider: fsm.activeTtsProvider,
          });

          // Deliver pending verified callback immediately if present
          const cbJobId = custom.callbackJobId ?? profile.pendingCallbackJobId;
          if (cbJobId) {
            const job = await store.getCallbackJob(cbJobId);
            if (job && job.verifiedAnswer && job.status !== 'DELIVERED') {
              await deliverCallbackJob(job);
              return;
            }
          }

          if (initialPersona !== 'LOBBY') {
            if (custom.announceStart === 'true') {
              history = [];
              await switchToPersona(initialPersona, true);
            } else {
              safeSend(
                socket,
                buildPersonaConfigMessage(personas[initialPersona], fsm.activeTtsProvider, fsm.coachingLanguage) as unknown as Record<string, unknown>,
              );
            }
          }
          armSilenceTimerIfReady();
        })();
        await setupPromise;
        return;
      }

      if (setupPromise) {
        await setupPromise;
      }
      if (!fsm) return;

      if (msg.type === 'prompt') {
        const prompt = msg as IncomingPrompt;
        if (prompt.last === false) return; // Ignore interim partial prompts
        silenceNudgeSentForTurn = false;
        if (typeof prompt.voicePrompt === 'string') {
          void handleUserTurn(prompt.voicePrompt);
        }
        return;
      }

      if (msg.type === 'set_coaching_language') {
        const rawCode = typeof msg.coachingLanguage === 'string' ? msg.coachingLanguage : undefined;
        if (!rawCode || !isValidCoachingLanguage(rawCode)) return;
        const resolved = resolveCoachingLanguage(rawCode);
        const cfg = fsm.setCoachingLanguage(resolved.code);
        safeSend(socket, cfg as unknown as Record<string, unknown>);
        if (profile) {
          profile.coachingLanguage = resolved.code;
          profile.updatedAt = new Date().toISOString();
          await store.saveProfile(profile);
        }
        await persistSnapshot();
        emitTelemetry('coaching_language_updated', {
          coachingLanguage: resolved.code,
          name: resolved.name,
          nativeName: resolved.nativeName,
        });
        return;
      }

      if (msg.type === 'dtmf') {
        const dtmf = msg as IncomingDtmf;
        const digit = String(dtmf.digit ?? '');
        silenceNudgeSentForTurn = false;
        clearSilenceTimer();
        abortActiveTurn();

        if (fsm.state === 'CALLBACK_CLOSING') return;

        const phrases = resolveCoachingLanguage(fsm.coachingLanguage).uiPhrases;
        const action = parseDtmfDigit(digit, personas);
        if (action.kind === 'switch_persona') {
          await switchToPersona(action.personaId, true);
        } else if (action.kind === 'lobby') {
          const lobbyCfg = fsm.transitionToLobby();
          safeSend(socket, lobbyCfg as unknown as Record<string, unknown>);
          await persistSnapshot();
          sendSegmentedReply(phrases.lobbyReturn, 'en-US');
          emitTelemetry('lobby_entered', {});
        } else if (action.kind === 'english_question_turn') {
          const cfg = fsm.setEnglishQuestionMode(true);
          if (cfg) {
            safeSend(socket, cfg as unknown as Record<string, unknown>);
            sendSegmentedReply(phrases.askInCoachLang, 'en-US');
            emitTelemetry('english_turn_enabled', { transcriptionLanguage: fsm.coachingLanguage });
          } else {
            sendSegmentedReply(phrases.askInCoachLangLobby, 'en-US');
          }
        } else if (action.kind === 'repeat_slower') {
          if (fsm.lastTargetPhrase) {
            sendSegmentedReply(`[slowly] ${fsm.lastTargetPhrase}`, 'target');
            emitTelemetry('repeat_slower', { phrase: fsm.lastTargetPhrase });
          } else {
            sendSegmentedReply(phrases.repeatHint, 'en-US');
          }
        }
        armSilenceTimerIfReady();
        return;
      }

      if (msg.type === 'interrupt') {
        const intr = msg as IncomingInterrupt;
        clearSilenceTimer();
        abortActiveTurn();

        const heard = typeof intr.utteranceUntilInterrupt === 'string'
          ? intr.utteranceUntilInterrupt
          : '';
        if (heard) {
          for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].role === 'assistant') {
              history[i].content = heard;
              break;
            }
          }
          await store.replaceLastAssistantTurn(fsm.userPhone, heard);
        }
        emitTelemetry('barge_in', {
          utteranceUntilInterrupt: heard,
          durationUntilInterruptMs: intr.durationUntilInterruptMs,
        });
        return;
      }

      if (msg.type === 'info') {
        const info = msg as IncomingInfo;
        if (info.name === 'configUpdated' && info.value && typeof info.value === 'object') {
          const val = info.value as {
            session?: { ttsProvider?: unknown };
            language?: Array<{ ttsProvider?: unknown }>;
          };
          const detected =
            normalizeProviderName(val.session?.ttsProvider) ??
            (Array.isArray(val.language)
              ? val.language.map((l) => normalizeProviderName(l?.ttsProvider)).find(Boolean) ?? null
              : null);
          if (detected && detected !== fsm.activeTtsProvider) {
            fsm.setActiveTtsProvider(detected);
            await persistSnapshot();
            emitTelemetry('tts_provider_updated', { ttsProvider: detected });
          }
        } else if (info.name === 'agentSpeaking') {
          const speaking = info.value === 'on' || info.value === true;
          agentIsSpeaking = speaking;
          if (speaking) {
            clearSilenceTimer();
            if (pendingHandoffEnd) {
              pendingHandoffEnd.sawSpeakingOn = true;
              if (pendingHandoffEnd.tailTimer) {
                clearTimeout(pendingHandoffEnd.tailTimer);
                pendingHandoffEnd.tailTimer = null;
              }
            }
          } else {
            if (pendingHandoffEnd && pendingHandoffEnd.sawSpeakingOn) {
              if (pendingHandoffEnd.tailTimer) clearTimeout(pendingHandoffEnd.tailTimer);
              pendingHandoffEnd.tailTimer = setTimeout(() => {
                fireCallbackEnd();
              }, 400);
              pendingHandoffEnd.tailTimer.unref?.();
            } else {
              armSilenceTimerIfReady();
            }
          }
        } else if (info.name === 'tokensPlayed') {
          emitTelemetry('tokens_played', { value: info.value });
        }
        return;
      }

      if (msg.type === 'error') {
        const errMsg = msg as IncomingError;
        const desc = String(errMsg.description ?? '');
        const code = String(errMsg.code ?? '');
        const isTtsError =
          code === '64111' ||
          code === '64112' ||
          desc.includes('64111') ||
          desc.includes('64112');
        const isIgnoredTimeout = desc.includes('input_timeout_exceeded');

        if (isTtsError && !isIgnoredTimeout) {
          consecutiveTtsErrors += 1;
          emitTelemetry('tts_error', { code: code || desc, consecutiveTtsErrors });
          if (consecutiveTtsErrors >= 2 || turnCount === 0) {
            safeSend(socket, {
              type: 'end',
              handoffData: JSON.stringify({
                reasonCode: 'tts-failover',
                errorCode: code || (desc.includes('64112') ? '64112' : '64111'),
              }),
            });
          }
        }
      }
    });

    socket.on('close', () => {
      closed = true;
      clearSilenceTimer();
      clearCallbackTimers();
      abortActiveTurn();

      if (!fsm) return;
      const closingFsm = fsm;
      const closingProfile = profile;
      const closingHistory = [...history];

      if (closingFsm.state === 'CALLBACK_CLOSING' && closingFsm.pendingCallbackJobId) {
        void worker.confirmOriginCallEnded(closingFsm.pendingCallbackJobId);
      }

      closingFsm.markEnded();

      // Non-blocking post-call summarizer (0ms live latency impact!)
      if (closingProfile && closingHistory.length > 0) {
        const lastPersona = closingFsm.getActivePersona();
        void llm
          .summarizeCall({
            existingSummary: closingProfile.rollingSummary,
            messages: closingHistory,
            lastPersonaName: lastPersona?.name,
            recentCorrections: closingProfile.recentCorrections,
          })
          .then(async (summary) => {
            if (!summary) return;
            const latest = await store.getProfile(closingFsm.userPhone);
            if (!latest) return;
            latest.rollingSummary = summary;
            latest.updatedAt = new Date().toISOString();
            await store.saveProfile(latest);
          })
          .catch((err) => {
            app.log.warn(`Post-call summary failed: ${err instanceof Error ? err.message : String(err)}`);
          });
      }
    });
  });

  // Expose helper to confirm buildLobbyConfigMessage imported cleanly if needed
  void buildLobbyConfigMessage;
}
