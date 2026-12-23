import type { AppEnv } from '../config/env.js';
import type { StateStore } from './types.js';
import { MemoryStore } from './memory.js';
import { RedisStore } from './redis.js';

export async function createStateStore(
  env: AppEnv,
  logger: { info: (msg: string) => void; warn: (msg: string) => void } = console,
): Promise<StateStore> {
  if (!env.REDIS_URL) {
    logger.info('REDIS_URL not set; using in-memory StateStore fallback');
    return new MemoryStore();
  }

  try {
    const store = await RedisStore.connect(env.REDIS_URL);
    logger.info('Connected to Redis StateStore');
    return store;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`Redis unreachable (${message}); falling back to in-memory StateStore`);
    return new MemoryStore();
  }
}
