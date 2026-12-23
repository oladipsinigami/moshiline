import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyFormbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { loadEnv, type AppEnv } from './config/env.js';
import { createPersonas, type PersonaDefinition, type PersonaId } from './config/personas.js';
import { createLlmProvider } from './llm/index.js';
import type { LLMProvider } from './llm/types.js';
import { createStateStore } from './store/index.js';
import type { StateStore } from './store/types.js';
import { SimEventBus, TwilioOutboundDispatcher, type OutboundDispatcher } from './twilio/client.js';
import { CallbackWorker } from './callback/worker.js';
import { registerTwimlRoutes } from './routes/twiml.js';
import { registerWsRoutes } from './routes/ws.js';
import { registerDemoRoutes } from './routes/demo.js';
import { registerVoiceRoutes } from './routes/voice.js';
import { VoiceService, type VoiceServiceLike } from './voice/voiceService.js';

export interface ServerOverrides {
  env?: AppEnv;
  store?: StateStore;
  llm?: LLMProvider;
  dispatcher?: OutboundDispatcher;
  simBus?: SimEventBus;
  voiceService?: VoiceServiceLike;
  originEndFallbackMs?: number;
  logger?: boolean;
}

export interface MoshiLineApp {
  app: FastifyInstance;
  env: AppEnv;
  personas: Record<PersonaId, PersonaDefinition>;
  store: StateStore;
  llm: LLMProvider;
  dispatcher: OutboundDispatcher;
  simBus: SimEventBus;
  worker: CallbackWorker;
  voiceService: VoiceServiceLike;
}

export async function createServer(overrides: ServerOverrides = {}): Promise<MoshiLineApp> {
  const env = overrides.env ?? loadEnv();
  const personas = createPersonas(env);

  const app = Fastify({
    logger: overrides.logger ?? env.NODE_ENV !== 'test',
  });

  const store =
    overrides.store ??
    (await createStateStore(env, {
      info: (m) => app.log.info(m),
      warn: (m) => app.log.warn(m),
    }));

  const llm =
    overrides.llm ??
    createLlmProvider(env, {
      info: (m) => app.log.info(m),
      warn: (m) => app.log.warn(m),
    });

  const simBus = overrides.simBus ?? new SimEventBus();
  const dispatcher = overrides.dispatcher ?? new TwilioOutboundDispatcher(env, simBus);

  const voiceService =
    overrides.voiceService ??
    new VoiceService({
      env,
      personas,
      llmProviderName: llm.name,
      logger: {
        info: (m) => app.log.info(m),
        warn: (m) => app.log.warn(m),
      },
    });

  const worker = new CallbackWorker({
    env,
    store,
    llm,
    dispatcher,
    simBus,
    originEndFallbackMs: overrides.originEndFallbackMs,
    logger: {
      info: (m) => app.log.info(m),
      warn: (m) => app.log.warn(m),
      error: (m) => app.log.error(m),
    },
  });

  await app.register(fastifyFormbody);
  // Register @fastify/websocket BEFORE websocket routes
  await app.register(fastifyWebsocket);

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.resolve(__dirname, '../public');
  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: '/public/',
    serve: true,
  });

  await registerTwimlRoutes(app, { env, personas, store, worker });
  await registerWsRoutes(app, { env, personas, store, llm, worker, simBus });
  await registerDemoRoutes(app, { env, personas, store, llm, dispatcher, simBus, publicDir });
  await registerVoiceRoutes(app, { voiceService });

  await worker.recoverPendingJobs();

  app.addHook('onClose', async () => {
    worker.stop();
    voiceService.close();
    await store.close();
  });

  return { app, env, personas, store, llm, dispatcher, simBus, worker, voiceService };
}
