import type { AppEnv } from '../config/env.js';
import type { LLMProvider } from './types.js';
import { OpenAiProvider } from './openai.js';
import { AnthropicProvider } from './anthropic.js';
import { MockProvider } from './mock.js';

export function createLlmProvider(
  env: AppEnv,
  logger: { warn: (msg: string) => void; info: (msg: string) => void } = console,
): LLMProvider {
  if (env.LLM_PROVIDER === 'openai') {
    if (!env.OPENAI_API_KEY) {
      if (env.NODE_ENV === 'production') {
        throw new Error('OPENAI_API_KEY is required when LLM_PROVIDER=openai in production');
      }
      logger.warn('OPENAI_API_KEY missing; falling back to mock LLM provider for local dev');
      return new MockProvider();
    }
    logger.info(`LLM provider initialized: openai (${env.OPENAI_MODEL})`);
    return new OpenAiProvider({
      apiKey: env.OPENAI_API_KEY,
      baseURL: env.OPENAI_BASE_URL,
      model: env.OPENAI_MODEL,
      verifierModel: env.OPENAI_VERIFIER_MODEL,
    });
  }

  if (env.LLM_PROVIDER === 'ollama') {
    logger.info(`LLM provider initialized: ollama (${env.OLLAMA_MODEL} @ ${env.OLLAMA_BASE_URL})`);
    return new OpenAiProvider({
      apiKey: 'ollama',
      baseURL: env.OLLAMA_BASE_URL,
      model: env.OLLAMA_MODEL,
      verifierModel: env.OLLAMA_MODEL,
      providerName: 'ollama',
    });
  }

  if (env.LLM_PROVIDER === 'anthropic') {
    if (!env.ANTHROPIC_API_KEY) {
      if (env.NODE_ENV === 'production') {
        throw new Error('ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic in production');
      }
      logger.warn('ANTHROPIC_API_KEY missing; falling back to mock LLM provider for local dev');
      return new MockProvider();
    }
    logger.info(`LLM provider initialized: anthropic (${env.ANTHROPIC_MODEL})`);
    return new AnthropicProvider({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.ANTHROPIC_MODEL,
      verifierModel: env.ANTHROPIC_VERIFIER_MODEL,
    });
  }

  logger.info('LLM provider initialized: mock ($0 offline mode)');
  return new MockProvider();
}
