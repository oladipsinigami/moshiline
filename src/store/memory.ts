import type {
  ActiveSessionSnapshot,
  CallbackJob,
  CallerProfile,
  StateStore,
  TurnRecord,
} from './types.js';

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_MAX_TURNS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export class MemoryStore implements StateStore {
  readonly kind = 'memory' as const;
  private profiles = new Map<string, TimedEntry<CallerProfile>>();
  private histories = new Map<string, TimedEntry<TurnRecord[]>>();
  private sessions = new Map<string, TimedEntry<ActiveSessionSnapshot>>();
  private callbacks = new Map<string, TimedEntry<CallbackJob>>();
  private pendingCallbackIds = new Set<string>();
  private locks = new Map<string, number>();
  private rateLimits = new Map<string, { count: number; resetAt: number }>();

  private readTimed<T>(map: Map<string, TimedEntry<T>>, key: string): T | null {
    const entry = map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      map.delete(key);
      return null;
    }
    return structuredClone(entry.value);
  }

  async getProfile(callerId: string): Promise<CallerProfile | null> {
    return this.readTimed(this.profiles, callerId);
  }

  async saveProfile(profile: CallerProfile): Promise<void> {
    this.profiles.set(profile.callerId, {
      value: structuredClone(profile),
      expiresAt: Date.now() + 30 * DAY_MS,
    });
  }

  async getHistory(callerId: string): Promise<TurnRecord[]> {
    return this.readTimed(this.histories, callerId) ?? [];
  }

  async appendHistory(
    callerId: string,
    entry: TurnRecord,
    maxTurns: number = DEFAULT_MAX_TURNS,
  ): Promise<void> {
    const current = (await this.getHistory(callerId)) ?? [];
    current.push(structuredClone(entry));
    const bounded = current.slice(-maxTurns);
    this.histories.set(callerId, {
      value: bounded,
      expiresAt: Date.now() + 7 * DAY_MS,
    });
  }

  async replaceLastAssistantTurn(callerId: string, newContent: string): Promise<void> {
    const current = (await this.getHistory(callerId)) ?? [];
    for (let i = current.length - 1; i >= 0; i--) {
      if (current[i].role === 'assistant') {
        current[i].content = newContent;
        break;
      }
    }
    this.histories.set(callerId, {
      value: current,
      expiresAt: Date.now() + 7 * DAY_MS,
    });
  }

  async getSession(callSid: string): Promise<ActiveSessionSnapshot | null> {
    return this.readTimed(this.sessions, callSid);
  }

  async saveSession(snapshot: ActiveSessionSnapshot): Promise<void> {
    this.sessions.set(snapshot.callSid, {
      value: structuredClone(snapshot),
      expiresAt: Date.now() + 2 * HOUR_MS,
    });
  }

  async deleteSession(callSid: string): Promise<void> {
    this.sessions.delete(callSid);
  }

  async getCallbackJob(jobId: string): Promise<CallbackJob | null> {
    return this.readTimed(this.callbacks, jobId);
  }

  async saveCallbackJob(job: CallbackJob): Promise<void> {
    this.callbacks.set(job.jobId, {
      value: structuredClone(job),
      expiresAt: Date.now() + DAY_MS,
    });
    if (job.status === 'DELIVERED' || job.status === 'FAILED') {
      this.pendingCallbackIds.delete(job.jobId);
    } else {
      this.pendingCallbackIds.add(job.jobId);
    }
  }

  async listPendingCallbacks(): Promise<CallbackJob[]> {
    const jobs: CallbackJob[] = [];
    for (const id of [...this.pendingCallbackIds]) {
      const job = await this.getCallbackJob(id);
      if (!job) {
        this.pendingCallbackIds.delete(id);
        continue;
      }
      if (job.status === 'DELIVERED' || job.status === 'FAILED') {
        this.pendingCallbackIds.delete(id);
        continue;
      }
      jobs.push(job);
    }
    return jobs;
  }

  async acquireCallbackLock(jobId: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.locks.get(jobId);
    if (existing && existing > now) return false;
    this.locks.set(jobId, now + ttlSeconds * 1000);
    return true;
  }

  async releaseCallbackLock(jobId: string): Promise<void> {
    this.locks.delete(jobId);
  }

  async checkRateLimit(key: string, maxRequests: number, windowSeconds: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.rateLimits.get(key);
    if (!existing || existing.resetAt <= now) {
      this.rateLimits.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      return true;
    }
    if (existing.count >= maxRequests) return false;
    existing.count += 1;
    return true;
  }

  async close(): Promise<void> {
    this.profiles.clear();
    this.histories.clear();
    this.sessions.clear();
    this.callbacks.clear();
    this.pendingCallbackIds.clear();
    this.locks.clear();
    this.rateLimits.clear();
  }
}
