import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { VoiceUnavailableError, type VoiceServiceLike } from '../voice/voiceService.js';

export interface VoiceRouteDeps {
  voiceService: VoiceServiceLike;
}

const ttsBodySchema = z.object({
  text: z.string().trim().min(1).max(1200),
  lang: z.string().trim().min(2).max(20).optional(),
  personaId: z.string().trim().min(1).max(40).optional(),
  slow: z.boolean().optional(),
  accentMode: z.enum(['target', 'native']).optional(),
});

const RAW_AUDIO_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/mpeg',
  'audio/mp3',
  'application/octet-stream',
];

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MIN_AUDIO_BYTES = 800;

const warmupBodySchema = z
  .object({
    greetingText: z.string().trim().min(1).max(1200).optional(),
    personaId: z.string().trim().min(1).max(40).optional(),
    coachingLanguage: z.string().trim().min(2).max(20).optional(),
    accentMode: z.enum(['target', 'native']).optional(),
  })
  .optional();

export async function registerVoiceRoutes(
  app: FastifyInstance,
  deps: VoiceRouteDeps,
): Promise<void> {
  const { voiceService } = deps;

  app.get('/api/voice/capabilities', async () => voiceService.getCapabilities());

  app.post('/api/voice/warmup', async (req, reply) => {
    const parsed = warmupBodySchema.safeParse(req.body);
    const opts = parsed.success ? parsed.data : undefined;
    try {
      const result = await voiceService.warmup(opts);
      return reply.code(200).send(result);
    } catch (err) {
      req.log.warn({ err }, 'Voice warmup failed');
      return reply.code(200).send({
        warmed: false,
        provider: voiceService.getCapabilities().sttProvider,
        error: (err as Error).message || 'Warmup failed',
      });
    }
  });

  app.post('/api/voice/tts', async (req, reply) => {
    const parsed = ttsBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid TTS request',
      });
    }

    try {
      const result = await voiceService.synthesize(parsed.data);
      reply.header('Content-Type', result.contentType);
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Voice-Provider', result.provider);
      reply.header('X-Voice-Name', result.voice);
      reply.header('X-Voice-Cached', result.cached ? '1' : '0');
      return reply.code(200).send(result.audio);
    } catch (err) {
      const message = (err as Error).message || 'TTS synthesis failed';
      if (err instanceof VoiceUnavailableError) {
        return reply.code(503).send({ fallback: 'browser_tts', error: message });
      }
      req.log.warn({ err }, 'TTS synthesis failed');
      return reply.code(503).send({ fallback: 'browser_tts', error: message });
    }
  });

  // Encapsulate raw audio Buffer parsers so existing JSON/formbody routes remain untouched
  await app.register(async (scope) => {
    for (const mime of RAW_AUDIO_TYPES) {
      scope.addContentTypeParser(
        mime,
        { parseAs: 'buffer', bodyLimit: MAX_AUDIO_BYTES },
        (_req, body, done) => {
          done(null, body);
        },
      );
    }

    scope.post('/api/voice/stt', async (req, reply) => {
      const rawBody = req.body;
      const audio = Buffer.isBuffer(rawBody)
        ? rawBody
        : typeof rawBody === 'string'
          ? Buffer.from(rawBody)
          : Buffer.alloc(0);

      if (audio.length < MIN_AUDIO_BYTES) {
        return reply.code(200).send({ text: '', skipped: true, provider: 'none' });
      }

      const query = (req.query ?? {}) as { personaId?: string; lang?: string };
      const contentTypeHeader = String(req.headers['content-type'] || 'audio/webm');

      try {
        const result = await voiceService.transcribe({
          audio,
          mimeType: contentTypeHeader,
          personaId: query.personaId,
          langHint: query.lang,
        });
        return reply.code(200).send(result);
      } catch (err) {
        const message = (err as Error).message || 'STT transcription failed';
        req.log.warn({ err }, 'STT transcription failed');
        return reply.code(503).send({ fallback: 'browser_stt', error: message });
      }
    });
  });
}
