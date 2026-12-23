import { Redis } from 'ioredis';
import type {
  ActiveSessionSnapshot,
  CallbackJob,
  CallerProfile,
  StateStore,
  TurnRecord,
} from './types.js';

const TTL_PROFILE = 30 * 24 * 60 * 60; // 30d
const TTL_HISTORY = 7 * 24 * 60 * 60; // 7d
const TTL_SESSION = 2 * 60 * 60; // 2h
const TTL_CALLBACK = 24 * 60 * 60; // 24h
const PENDING_SET_KEY = 'callback:pending';

export class RedisStore implements StateStore {
  readonly kind = 'redis' as const;
  private client: Redis;

  constructor(client: Redis) {
    this.client = client;
  }

  static async connect(redisUrl: string, timeoutMs = 2500): Promise<RedisStore> {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: timeoutMs,
      enableReadyCheck: true,
    });
    // Avoid unhandled error event crashing process while probing connection
    client.on('error', () => {
      /* handled by connect promise / callers */
    });
    await client.connect();
    await client.ping();
    return new RedisStore(client);
  }

  private profileKey(callerId: string): string {
    return `caller:${callerId}:profile`;
  }

  private historyKey(callerId: string): string {
    return `caller:${callerId}:history`;
  }

  private sessionKey(callSid: string): string {
    return `session:${callSid}`;
  }

  private callbackKey(jobId: string): string {
    return `callback:${jobId}`;
  }

  private lockKey(jobId: string): string {
    return `callback:lock:${jobId}`;
  }

  async getProfile(callerId: string): Promise<CallerProfile | null> {
    const raw = await this.client.get(this.profileKey(callerId));
    return raw ? (JSON.parse(raw) as CallerProfile) : null;
  }

  async saveProfile(profile: CallerProfile): Promise<void> {
    await this.client.set(this.profileKey(profile.callerId), JSON.stringify(profile), 'EX', TTL_PROFILE);
  }

  async getHistory(callerId: string): Promise<TurnRecord[]> {
    const raw = await this.client.get(this.historyKey(callerId));
    return raw ? (JSON.parse(raw) as TurnRecord[]) : [];
  }

  async appendHistory(callerId: string, entry: TurnRecord, maxTurns = 20): Promise<void> {
    const current = await this.getHistory(callerId);
    current.push(entry);
    const bounded = current.slice(-maxTurns);
    await this.client.set(this.historyKey(callerId), JSON.stringify(bounded), 'EX', TTL_HISTORY);
  }

  async replaceLastAssistantTurn(callerId: string, newContent: string): Promise<void> {
    const current = await this.getHistory(callerId);
    for (let i = current.length - 1; i >= 0; i--) {
      if (current[i].role === 'assistant') {
        current[i].content = newContent;
        break;
      }
    }
    await this.client.set(this.historyKey(callerId), JSON.stringify(current), 'EX', TTL_HISTORY);
  }

  async getSession(callSid: string): Promise<ActiveSessionSnapshot | null> {
    const raw = await this.client.get(this.sessionKey(callSid));
    return raw ? (JSON.parse(raw) as ActiveSessionSnapshot) : null;
  }

  async saveSession(snapshot: ActiveSessionSnapshot): Promise<void> {
    await this.client.set(this.sessionKey(snapshot.callSid), JSON.stringify(snapshot), 'EX', TTL_SESSION);
  }

  async deleteSession(callSid: string): Promise<void> {
    await this.client.del(this.sessionKey(callSid));
  }

  async getCallbackJob(jobId: string): Promise<CallbackJob | null> {
    const raw = await this.client.get(this.callbackKey(jobId));
    return raw ? (JSON.parse(raw) as CallbackJob) : null;
  }

  async saveCallbackJob(job: CallbackJob): Promise<void> {
    const key = this.callbackKey(job.jobId);
    await this.client.set(key, JSON.stringify(job), 'EX', TTL_CALLBACK);
    if (job.status === 'DELIVERED' || job.status === 'FAILED') {
      await this.client.srem(PENDING_SET_KEY, job.jobId);
    } else {
      await this.client.sadd(PENDING_SET_KEY, job.jobId);
    }
  }

  async listPendingCallbacks(): Promise<CallbackJob[]> {
    const ids = await this.client.smembers(PENDING_SET_KEY);
    const jobs: CallbackJob[] = [];
    for (const id of ids) {
      const job = await this.getCallbackJob(id);
      if (!job || job.status === 'DELIVERED' || job.status === 'FAILED') {
        await this.client.srem(PENDING_SET_KEY, id);
        continue;
      }
      jobs.push(job);
    }
    return jobs;
  }

  async acquireCallbackLock(jobId: string, ttlSeconds: number): Promise<boolean> {
    const res = await this.client.set(this.lockKey(jobId), '1', 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }

  async releaseCallbackLock(jobId: string): Promise<void> {
    await this.client.del(this.lockKey(jobId));
  }

  async checkRateLimit(key: string, maxRequests: number, windowSeconds: number): Promise<boolean> {
    const fullKey = `ratelimit:${key}`;
    const count = await this.client.incr(fullKey);
    if (count === 1) {
      await this.client.expire(fullKey, windowSeconds);
    }
    return count <= maxRequests;
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}
