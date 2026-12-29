import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import twilio from 'twilio';
import { z } from 'zod';
import {
  COACHING_LANGUAGE_LIST,
  DEFAULT_COACHING_LANGUAGE,
} from '../config/coachingLanguages.js';
import type { AppEnv } from '../config/env.js';
import { getPersonaGender, type PersonaDefinition, type PersonaId } from '../config/personas.js';
import type { LLMProvider } from '../llm/types.js';
import type { StateStore } from '../store/types.js';
import type { OutboundDispatcher, SimEventBus } from '../twilio/client.js';

export interface DemoRouteDeps {
  env: AppEnv;
  personas: Record<PersonaId, PersonaDefinition>;
  store: StateStore;
  llm: LLMProvider;
  dispatcher: OutboundDispatcher;
  simBus: SimEventBus;
  publicDir: string;
}

const demoCallBodySchema = z.object({
  phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Phone number must be valid E.164 format (e.g. +14155550199)'),
  accessCode: z.string().min(1),
});

const twilioTokenBodySchema = z.object({
  accessCode: z.string().min(1),
  identity: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{3,40}$/, 'Identity must be 3-40 alphanumeric, underscore, or hyphen characters')
    .optional(),
});

export async function registerDemoRoutes(
  app: FastifyInstance,
  deps: DemoRouteDeps,
): Promise<void> {
  const { env, personas, store, llm, dispatcher, simBus, publicDir } = deps;

  app.get('/health', async () => ({
    status: 'ok',
    app: env.APP_NAME,
    llmProvider: llm.name,
    storeKind: store.kind,
    twilioConfigured: env.isTwilioConfigured,
    twilioWebrtcConfigured: env.isTwilioWebrtcConfigured,
    ttsPrimaryProvider: env.TTS_PRIMARY_PROVIDER,
    ttsFallbackProvider: env.TTS_FALLBACK_PROVIDER,
    elevenLabsModel: env.ELEVENLABS_MODEL,
    callbackDelaySeconds: env.CALLBACK_DELAY_SECONDS,
  }));

  app.get('/api/languages', async () => ({
    default: DEFAULT_COACHING_LANGUAGE,
    languages: COACHING_LANGUAGE_LIST.map(({ code, name, nativeName }) => ({
      code,
      name,
      nativeName,
    })),
  }));

  app.get('/api/personas', async () => ({
    personas: Object.values(personas).map((p) => ({
      id: p.id,
      dtmfDigit: p.dtmfDigit,
      name: p.name,
      title: p.title,
      gender: getPersonaGender(p.id),
      languageFamily: p.languageFamily,
      languageName: p.languageName,
      registerLabel: p.registerLabel,
      ttsLanguage: p.ttsLanguage,
      transcriptionLanguage: p.transcriptionLanguage,
      speechModel: p.speechModel,
      turnDetection: p.turnDetection,
      voice: {
        elevenLabsVoiceId: p.voice.elevenLabsVoiceId,
        googleVoice: p.voice.googleVoice,
      },
    })),
  }));

  app.get('/api/sim/profile', async (req) => {
    const query = (req.query ?? {}) as { callerId?: string };
    const callerId = query.callerId?.trim() || 'sim:local-user';
    const profile = await store.getProfile(callerId);
    const pendingJobs = (await store.listPendingCallbacks()).filter(
      (j) => j.callerId === callerId,
    );
    return { callerId, profile, pendingJobs };
  });

  // SSE stream for browser simulator (live telemetry + simulated callback rings)
  app.get('/api/sim/events', async (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    req.socket.setNoDelay(true);
    reply.raw.flushHeaders();
    reply.raw.write(': connected\n\n');

    const unsubscribe = simBus.subscribe((ev) => {
      reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    });

    const keepAlive = setInterval(() => {
      reply.raw.write(': ping\n\n');
    }, 15000);
    keepAlive.unref?.();

    req.raw.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // Twilio Voice JS SDK browser bundle (served locally so WebRTC works without external CDN dependency)
  // Source: https://www.twilio.com/docs/voice/sdks/javascript
  let cachedTwilioSdk: Buffer | null = null;
  app.get('/vendor/twilio.min.js', async (_req, reply) => {
    try {
      if (!cachedTwilioSdk) {
        const sdkPath = path.resolve(publicDir, '../node_modules/@twilio/voice-sdk/dist/twilio.min.js');
        cachedTwilioSdk = await readFile(sdkPath);
      }
      reply.header('Content-Type', 'application/javascript; charset=utf-8');
      reply.header('Cache-Control', 'public, max-age=86400');
      return reply.code(200).send(cachedTwilioSdk);
    } catch {
      return reply.code(404).send({ error: 'Twilio Voice SDK bundle not found' });
    }
  });

  // Short-lived AccessToken for Twilio Voice JS SDK (WebRTC calling on free trial accounts)
  // Source: https://www.twilio.com/docs/voice/sdks/javascript
  app.post('/api/twilio/token', async (req, reply) => {
    const parsed = twilioTokenBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
    }

    if (parsed.data.accessCode !== env.DEMO_ACCESS_CODE) {
      return reply.code(401).send({ error: 'Invalid demo access code' });
    }

    if (!env.isTwilioWebrtcConfigured) {
      return reply.code(503).send({
        error:
          'Twilio WebRTC is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET, and TWILIO_TWIML_APP_SID.',
      });
    }

    const rateOk = await store.checkRateLimit('demo:webrtc-token', 30, 600);
    if (!rateOk) {
      return reply.code(429).send({ error: 'Rate limit exceeded. Please wait a few minutes and try again.' });
    }

    const identity = parsed.data.identity ?? `judge_${crypto.randomBytes(4).toString('hex')}`;
    const { AccessToken } = twilio.jwt;
    const { VoiceGrant } = AccessToken;
    const token = new AccessToken(
      env.TWILIO_ACCOUNT_SID!,
      env.TWILIO_API_KEY!,
      env.TWILIO_API_SECRET!,
      { identity, ttl: 1800 },
    );
    token.addGrant(
      new VoiceGrant({
        outgoingApplicationSid: env.TWILIO_TWIML_APP_SID!,
        incomingAllow: true,
      }),
    );

    return reply.code(200).send({
      ok: true,
      token: token.toJwt(),
      identity,
      ttlSeconds: 1800,
    });
  });

  // Protected judge "Call Me Now" outbound trigger
  app.post('/api/demo/call', async (req, reply) => {
    const parsed = demoCallBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
    }

    const { phoneNumber, accessCode } = parsed.data;
    if (accessCode !== env.DEMO_ACCESS_CODE) {
      return reply.code(401).send({ error: 'Invalid demo access code' });
    }

    if (
      env.ALLOWED_DIAL_PREFIXES.length > 0 &&
      !env.ALLOWED_DIAL_PREFIXES.some((prefix) => phoneNumber.startsWith(prefix))
    ) {
      return reply.code(403).send({ error: 'Destination country prefix is not enabled for this demo' });
    }

    const perNumberOk = await store.checkRateLimit(`demo:num:${phoneNumber}`, 2, 600);
    const globalOk = await store.checkRateLimit('demo:global', 15, 600);
    if (!perNumberOk || !globalOk) {
      return reply.code(429).send({ error: 'Rate limit exceeded. Please wait a few minutes and try again.' });
    }

    const protoHeader = req.headers['x-forwarded-proto'];
    const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol;
    const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0].trim()
      ?? req.headers.host
      ?? `localhost:${env.PORT}`;
    const base = env.PUBLIC_BASE_URL ?? `${proto}://${host}`;

    const result = await dispatcher.placeOutboundCall({
      to: phoneNumber,
      url: `${base}/twiml`,
      statusCallback: `${base}/twiml/status`,
      timeLimitSeconds: env.OUTBOUND_CALL_TIME_LIMIT_SECONDS,
    });

    return reply.code(200).send({
      ok: true,
      mode: result.mode,
      callSid: result.callSid,
      maxDurationSeconds: env.OUTBOUND_CALL_TIME_LIMIT_SECONDS,
    });
  });

  app.get('/', async (_req, reply) => reply.redirect('/simulator'));
  app.get('/simulator', async (_req, reply) => reply.sendFile('simulator.html', publicDir));
  app.get('/demo', async (_req, reply) => reply.sendFile('demo.html', publicDir));
  app.get('/favicon.ico', async (_req, reply) => reply.code(204).send());
}
