import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppEnv } from '../config/env.js';
import type { PersonaDefinition, PersonaId, TtsProvider } from '../config/personas.js';
import {
  buildElevenLabsVoiceString,
  buildWelcomeGreeting,
  getActivePersonaVoiceString,
  getEnglishVoiceForPersona,
  getLobbyVoiceProfile,
} from '../config/personas.js';
import { normalizeCanonicalUserPhone } from '../fsm/sessionFsm.js';
import type { StateStore } from '../store/types.js';
import type { CallbackWorker } from '../callback/worker.js';
import { validateTwilioHttpSignature } from '../twilio/signature.js';

export interface TwimlRouteDeps {
  env: AppEnv;
  personas: Record<PersonaId, PersonaDefinition>;
  store: StateStore;
  worker: CallbackWorker;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function resolvePublicHttpBase(env: AppEnv, req: FastifyRequest): string {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol || 'http';
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host ?? `localhost:${env.PORT}`;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : `localhost:${env.PORT}`;
  return `${proto}://${host}`;
}

export interface BuildTwimlOptions {
  env: AppEnv;
  personas: Record<PersonaId, PersonaDefinition>;
  wsUrl: string;
  actionUrl: string;
  welcomeGreeting: string;
  userPhone: string;
  startingPersonaId: 'LOBBY' | PersonaId;
  ttsProvider: TtsProvider;
  includeFailover?: boolean;
  callbackJobId?: string;
  resumeSessionId?: string;
}

export function buildConversationRelayTwiml(opts: BuildTwimlOptions): string {
  const { env, personas, ttsProvider, startingPersonaId } = opts;
  const fallbackTts: TtsProvider = env.TTS_FALLBACK_PROVIDER;
  const includeFailover = opts.includeFailover !== false && ttsProvider !== fallbackTts;

  const lobby = getLobbyVoiceProfile(env);
  const enVoicePrimary =
    startingPersonaId === 'LOBBY'
      ? ttsProvider === 'ElevenLabs'
        ? buildElevenLabsVoiceString(
            lobby.elevenLabsVoiceId,
            lobby.elevenLabsModel,
            lobby.stability,
            lobby.similarity,
          )
        : ttsProvider === 'Google'
          ? lobby.googleVoice
          : lobby.amazonVoice
      : getEnglishVoiceForPersona(personas[startingPersonaId], ttsProvider);

  const enVoiceFallback =
    startingPersonaId === 'LOBBY'
      ? fallbackTts === 'Google'
        ? lobby.googleVoice
        : lobby.amazonVoice
      : fallbackTts === 'Google'
        ? personas[startingPersonaId].voice.enFallbackGoogleVoice
        : personas[startingPersonaId].voice.enFallbackAmazonVoice;

  const jaPersona = personas.ja_standard;
  const esPersona = personas.es_socio;
  const zhPersona = personas.zh_pro;

  const activePersona = startingPersonaId === 'LOBBY' ? null : personas[startingPersonaId];
  const activeTtsLang = activePersona ? activePersona.ttsLanguage : 'en-US';
  const activeSttLang = activePersona ? activePersona.transcriptionLanguage : 'en-US';
  const activeVoice = activePersona
    ? getActivePersonaVoiceString(activePersona, ttsProvider)
    : enVoicePrimary;
  const activeSttProvider = activePersona ? activePersona.transcriptionProvider : 'Deepgram';
  const activeSpeechModel = activePersona ? activePersona.speechModel : 'nova-3-general';
  const activeTd = activePersona
    ? activePersona.turnDetection
    : {
        turnDetection: true as const,
        turnMinSilence: 500,
        speechTimeout: 2100,
        eotThreshold: 0.8,
        interruptSensitivity: 'high' as const,
      };

  const languages: Array<{
    code: string;
    ttsProvider?: TtsProvider;
    voice?: string;
    transcriptionProvider?: 'Deepgram' | 'Google';
    speechModel?: string;
    hints?: string;
  }> = [
    {
      code: 'en-US',
      ttsProvider,
      voice: enVoicePrimary,
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      hints: 'Japanese,Spanish,Mandarin,Chinese,Takeshi,Haruka,Ren,Mateo,Elena,Carlos,Master Lin,Mei,Xiao Bao',
    },
    {
      code: 'ja-JP',
      ttsProvider,
      voice: getActivePersonaVoiceString(
        startingPersonaId.startsWith('ja_') ? personas[startingPersonaId as PersonaId] : jaPersona,
        ttsProvider,
      ),
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      hints: jaPersona.hints.join(','),
    },
    {
      code: 'es-ES',
      ttsProvider,
      voice: getActivePersonaVoiceString(
        startingPersonaId.startsWith('es_') ? personas[startingPersonaId as PersonaId] : esPersona,
        ttsProvider,
      ),
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      hints: esPersona.hints.join(','),
    },
    {
      // Mandarin TTS (cmn-CN) decoupled from Deepgram STT (zh-CN) to avoid 64101/64106
      code: zhPersona.ttsLanguage,
      ttsProvider,
      voice: getActivePersonaVoiceString(
        startingPersonaId.startsWith('zh_') ? personas[startingPersonaId as PersonaId] : zhPersona,
        ttsProvider,
      ),
    },
  ];

  // Add separate STT language entry for Mandarin (zh-CN / nova-2-general) if distinct from ttsLanguage
  if (zhPersona.transcriptionLanguage !== zhPersona.ttsLanguage) {
    languages.push({
      code: zhPersona.transcriptionLanguage,
      transcriptionProvider: zhPersona.transcriptionProvider,
      speechModel: zhPersona.speechModel,
      hints: zhPersona.hints.join(','),
    });
  }

  const languageXml = languages
    .map((l) => {
      const attrs = [`code="${escapeXml(l.code)}"`];
      if (l.ttsProvider) attrs.push(`ttsProvider="${escapeXml(l.ttsProvider)}"`);
      if (l.voice) attrs.push(`voice="${escapeXml(l.voice)}"`);
      if (l.transcriptionProvider) attrs.push(`transcriptionProvider="${escapeXml(l.transcriptionProvider)}"`);
      if (l.speechModel) attrs.push(`speechModel="${escapeXml(l.speechModel)}"`);
      if (l.hints) attrs.push(`hints="${escapeXml(l.hints)}"`);
      return `      <Language ${attrs.join(' ')} />`;
    })
    .join('\n');

  const failoverEntries: string[] = [
    `        <Language code="en-US" ttsProvider="${escapeXml(fallbackTts)}" voice="${escapeXml(enVoiceFallback)}" transcriptionProvider="Google" speechModel="long" />`,
    `        <Language code="ja-JP" ttsProvider="${escapeXml(fallbackTts)}" voice="${escapeXml(fallbackTts === 'Google' ? jaPersona.voice.googleVoice : jaPersona.voice.amazonVoice)}" transcriptionProvider="Google" speechModel="long" />`,
    `        <Language code="es-ES" ttsProvider="${escapeXml(fallbackTts)}" voice="${escapeXml(fallbackTts === 'Google' ? esPersona.voice.googleVoice : esPersona.voice.amazonVoice)}" transcriptionProvider="Google" speechModel="long" />`,
    `        <Language code="${escapeXml(zhPersona.ttsLanguage)}" ttsProvider="${escapeXml(fallbackTts)}" voice="${escapeXml(fallbackTts === 'Google' ? zhPersona.voice.googleVoice : zhPersona.voice.amazonVoice)}" />`,
  ];
  if (zhPersona.transcriptionLanguage !== zhPersona.ttsLanguage) {
    failoverEntries.push(
      `        <Language code="${escapeXml(zhPersona.transcriptionLanguage)}" transcriptionProvider="Google" speechModel="long" />`,
    );
  }

  const failoverXml = includeFailover
    ? `      <Failover>\n${failoverEntries.join('\n')}\n      </Failover>\n`
    : '';

  const parameters: Array<{ name: string; value: string }> = [
    { name: 'userPhone', value: opts.userPhone },
    { name: 'startingPersonaId', value: startingPersonaId },
    { name: 'ttsProvider', value: ttsProvider },
  ];
  if (opts.callbackJobId) {
    parameters.push({ name: 'callbackJobId', value: opts.callbackJobId });
  }
  if (opts.resumeSessionId) {
    parameters.push({ name: 'resumeSessionId', value: opts.resumeSessionId });
  }

  const paramsXml = parameters
    .map((p) => `      <Parameter name="${escapeXml(p.name)}" value="${escapeXml(p.value)}" />`)
    .join('\n');

  const crAttrs = [
    `url="${escapeXml(opts.wsUrl)}"`,
    `welcomeGreeting="${escapeXml(opts.welcomeGreeting)}"`,
    `welcomeGreetingInterruptible="any"`,
    `ttsLanguage="${escapeXml(activeTtsLang)}"`,
    `transcriptionLanguage="${escapeXml(activeSttLang)}"`,
    `ttsProvider="${escapeXml(ttsProvider)}"`,
    `voice="${escapeXml(activeVoice)}"`,
    `transcriptionProvider="${escapeXml(activeSttProvider)}"`,
    `speechModel="${escapeXml(activeSpeechModel)}"`,
    `profanityFilter="false"`,
    `turnDetection="true"`,
    `turnMinSilence="${activeTd.turnMinSilence}"`,
    `speechTimeout="${activeTd.speechTimeout}"`,
    `eotThreshold="${activeTd.eotThreshold}"`,
    `echoPromptFiltering="true"`,
    // Filters short learner fillers ("uh-huh", "yeah", "okay") so they do not interrupt the tutor
    // Source: https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
    `ignoreBackchannel="true"`,
    `dtmfDetection="true"`,
    `interruptible="any"`,
    `interruptSensitivity="${activeTd.interruptSensitivity}"`,
    `reportInputDuringAgentSpeech="dtmf"`,
    `applicationReconnect="true"`,
    `events="config-updated speaker-events tokens-played"`,
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(opts.actionUrl)}">
    <ConversationRelay ${crAttrs.join(' ')}>
${languageXml}
${failoverXml}${paramsXml}
    </ConversationRelay>
  </Connect>
</Response>`;
}

export async function registerTwimlRoutes(
  app: FastifyInstance,
  deps: TwimlRouteDeps,
): Promise<void> {
  const { env, personas, store, worker } = deps;

  const rejectInvalidSignature = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!validateTwilioHttpSignature(env, req)) {
      reply.code(403).type('text/plain').send('Invalid Twilio signature');
      return true;
    }
    return false;
  };

  app.post('/twiml', async (req, reply) => {
    if (rejectInvalidSignature(req, reply)) return;

    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const userPhone = normalizeCanonicalUserPhone({
      direction: body.Direction ?? 'inbound',
      from: body.From,
      to: body.To,
    });

    const profile = await store.getProfile(userPhone);
    let startingPersonaId: 'LOBBY' | PersonaId = profile?.lastPersonaId ?? 'LOBBY';
    let callbackJobId: string | undefined;

    if (profile?.pendingCallbackJobId) {
      const pendingJob = await store.getCallbackJob(profile.pendingCallbackJobId);
      if (pendingJob && pendingJob.verifiedAnswer && pendingJob.status !== 'DELIVERED') {
        startingPersonaId = pendingJob.personaId;
        callbackJobId = pendingJob.jobId;
      }
    }

    const base = resolvePublicHttpBase(env, req);
    const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const welcomeGreeting = buildWelcomeGreeting(env, profile, personas, Boolean(callbackJobId));

    const xml = buildConversationRelayTwiml({
      env,
      personas,
      wsUrl: `${wsBase}/ws`,
      actionUrl: `${base}/twiml/action?attempt=1&ttsProvider=${encodeURIComponent(env.TTS_PRIMARY_PROVIDER)}`,
      welcomeGreeting,
      userPhone,
      startingPersonaId,
      ttsProvider: env.TTS_PRIMARY_PROVIDER,
      callbackJobId,
    });

    return reply.code(200).type('application/xml').send(xml);
  });

  app.post('/twiml/callback', async (req, reply) => {
    if (rejectInvalidSignature(req, reply)) return;

    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const jobId = query.jobId;

    const job = jobId ? await store.getCallbackJob(jobId) : null;
    const userPhone =
      job?.callerId ??
      normalizeCanonicalUserPhone({
        direction: 'outbound',
        from: body.From,
        to: body.To,
      });

    const profile = await store.getProfile(userPhone);
    const startingPersonaId: 'LOBBY' | PersonaId =
      job?.personaId ?? profile?.lastPersonaId ?? 'LOBBY';
    const base = resolvePublicHttpBase(env, req);
    const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');

    const welcomeGreeting = buildWelcomeGreeting(env, profile, personas, true);
    const xml = buildConversationRelayTwiml({
      env,
      personas,
      wsUrl: `${wsBase}/ws`,
      actionUrl: `${base}/twiml/action?attempt=1&ttsProvider=${encodeURIComponent(env.TTS_PRIMARY_PROVIDER)}`,
      welcomeGreeting,
      userPhone,
      startingPersonaId,
      ttsProvider: env.TTS_PRIMARY_PROVIDER,
      callbackJobId: job?.jobId,
    });

    return reply.code(200).type('application/xml').send(xml);
  });

  app.post('/twiml/action', async (req, reply) => {
    if (rejectInvalidSignature(req, reply)) return;

    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const attempt = Number(query.attempt ?? '1');
    const errorCode = body.ErrorCode ?? '';
    const rawHandoff = body.HandoffData ?? '';

    let handoff: Record<string, string | undefined> = {};
    if (rawHandoff) {
      try {
        handoff = JSON.parse(rawHandoff) as Record<string, string | undefined>;
      } catch {
        handoff = {};
      }
    }

    // Async callback hangup confirmed -> start outbound delay countdown NOW!
    if (handoff.reasonCode === 'async_callback' && handoff.jobId) {
      await worker.confirmOriginCallEnded(handoff.jobId);
      return reply
        .code(200)
        .type('application/xml')
        .send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    }

    // Mid-call or startup TTS failover reconnect (64111 / 64112 or handoff tts-failover)
    const isTtsFailover =
      handoff.reasonCode === 'tts-failover' ||
      errorCode === '64111' ||
      errorCode === '64112';

    if (isTtsFailover && attempt < 2) {
      const callSid = body.CallSid ?? '';
      const snapshot = callSid ? await store.getSession(callSid) : null;
      const userPhone =
        snapshot?.userPhone ??
        normalizeCanonicalUserPhone({
          direction: body.Direction ?? 'inbound',
          from: body.From,
          to: body.To,
        });

      const base = resolvePublicHttpBase(env, req);
      const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');

      const xml = buildConversationRelayTwiml({
        env,
        personas,
        wsUrl: `${wsBase}/ws`,
        actionUrl: `${base}/twiml/action?attempt=${attempt + 1}&ttsProvider=${encodeURIComponent(env.TTS_FALLBACK_PROVIDER)}`,
        welcomeGreeting: 'Switching voice backup now—let us continue right where we left off.',
        userPhone,
        startingPersonaId: snapshot?.activePersonaId ?? 'LOBBY',
        ttsProvider: env.TTS_FALLBACK_PROVIDER,
        includeFailover: false,
        resumeSessionId: callSid || undefined,
      });

      return reply.code(200).type('application/xml').send(xml);
    }

    return reply
      .code(200)
      .type('application/xml')
      .send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  app.post('/twiml/status', async (req, reply) => {
    if (rejectInvalidSignature(req, reply)) return;

    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const jobId = query.jobId;
    const callStatus = body.CallStatus ?? '';

    if (jobId && callStatus) {
      await worker.handleCallStatus(jobId, callStatus);
    }

    return reply.code(200).type('application/json').send({ ok: true });
  });
}
