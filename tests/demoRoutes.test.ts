import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';
import type { SimBusEvent } from '../src/twilio/client.js';

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  bufferRef: { text: string },
  predicate: (text: string) => boolean,
  timeoutMs = 2000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(bufferRef.text)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for SSE chunk. Buffer so far: ${JSON.stringify(bufferRef.text)}`);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Timed out waiting for SSE chunk. Buffer so far: ${JSON.stringify(bufferRef.text)}`)),
            remaining,
          );
        }),
      ]);
      if (result.done) {
        throw new Error(`SSE stream closed unexpectedly. Buffer so far: ${JSON.stringify(bufferRef.text)}`);
      }
      bufferRef.text += decoder.decode(result.value, { stream: true });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return bufferRef.text;
}

describe('Demo routes: /favicon.ico and /api/sim/events SSE stream', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('returns HTTP 204 for GET /favicon.ico', async () => {
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      logger: false,
    });

    const res = await instance.app.inject({
      method: 'GET',
      url: '/favicon.ico',
    });

    expect(res.statusCode).toBe(204);
    expect(res.payload).toBe('');
  });

  it('streams GET /api/sim/events with SSE headers, X-Accel-Buffering: no, and immediate simBus delivery', async () => {
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      logger: false,
    });

    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    expect(port).toBeGreaterThan(0);

    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/sim/events`, {
        signal: controller.signal,
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      expect(res.headers.get('x-accel-buffering')).toBe('no');
      expect(res.body).not.toBeNull();

      reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const bufferRef = { text: '' };

      // Confirm initial SSE handshake comment flushes immediately
      await readUntil(reader, decoder, bufferRef, (text) => text.includes(': connected\n\n'));

      const publishedEvent: SimBusEvent = {
        type: 'telemetry',
        callSid: 'CA_SSE_TEST_1',
        callerId: 'sim:local-user',
        event: 'persona_switched',
        data: { personaId: 'ja_standard', name: 'Haruka' },
        timestamp: new Date().toISOString(),
      };

      const startedAt = Date.now();
      instance.simBus.publish(publishedEvent);

      const fullText = await readUntil(
        reader,
        decoder,
        bufferRef,
        (text) => /data: .+\n\n/.test(text),
      );
      const elapsedMs = Date.now() - startedAt;

      const match = fullText.match(/data: (.+)\n\n/);
      expect(match).not.toBeNull();
      const parsed = JSON.parse(match![1]) as SimBusEvent;
      expect(parsed).toEqual(publishedEvent);
      expect(elapsedMs).toBeLessThan(1000);
    } finally {
      controller.abort();
      if (reader) {
        await reader.cancel().catch(() => undefined);
      }
    }
  });
});
