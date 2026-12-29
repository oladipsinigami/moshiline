import { afterEach, describe, expect, it } from 'vitest';
import twilio from 'twilio';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';

describe('TwiML generation, canonical caller ID, and Twilio signature validation', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('returns compliant Conversation Relay TwiML with profanityFilter=false, Failover, Mandarin split, and canonical userPhone', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      PUBLIC_BASE_URL: 'https://moshiline.example.com',
      TWILIO_VALIDATE_SIGNATURE: 'false',
    });
    instance = await createServer({ env, logger: false });

    const res = await instance.app.inject({
      method: 'POST',
      url: '/twiml',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'CallSid=CA123&Direction=inbound&From=%2B14155550111&To=%2B14155550999',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/xml');
    const xml = res.payload;
    expect(xml).toContain('url="wss://moshiline.example.com/ws"');
    expect(xml).toContain('profanityFilter="false"');
    expect(xml).toContain('turnDetection="true"');
    expect(xml).toContain('ignoreBackchannel="true"');
    expect(xml).toContain('applicationReconnect="true"');
    expect(xml).toContain('events="config-updated speaker-events tokens-played"');
    expect(xml).toContain('<Failover>');
    expect(xml).toContain('code="cmn-CN"');
    expect(xml).toContain('code="zh-CN"');
    expect(xml).toContain('speechModel="nova-2-general"');
    expect(xml).toContain('<Parameter name="userPhone" value="+14155550111" />');
    expect(xml).toContain('action="https://moshiline.example.com/twiml/action?attempt=1');
  });

  it('validates X-Twilio-Signature against canonical PUBLIC_BASE_URL and rejects spoofed requests', async () => {
    const authToken = 'test_secret_token_12345';
    const baseUrl = 'https://proxy.example.com';
    const env = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      PUBLIC_BASE_URL: baseUrl,
      TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
      TWILIO_AUTH_TOKEN: authToken,
      TWILIO_PHONE_NUMBER: '+14155550999',
      TWILIO_VALIDATE_SIGNATURE: 'true',
    });
    instance = await createServer({ env, logger: false });

    const params = { CallSid: 'CA999', Direction: 'inbound', From: '+14155550123', To: '+14155550999' };
    const formBody = new URLSearchParams(params).toString();

    const bad = await instance.app.inject({
      method: 'POST',
      url: '/twiml',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'invalid_sig',
      },
      payload: formBody,
    });
    expect(bad.statusCode).toBe(403);

    const validSig = twilio.getExpectedTwilioSignature(authToken, `${baseUrl}/twiml`, params);
    const good = await instance.app.inject({
      method: 'POST',
      url: '/twiml',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': validSig,
      },
      payload: formBody,
    });
    expect(good.statusCode).toBe(200);
  });

  it('reconnects to fallback Google TTS when /twiml/action receives tts-failover handoffData', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      PUBLIC_BASE_URL: 'https://moshiline.example.com',
      TTS_FALLBACK_PROVIDER: 'Google',
    });
    instance = await createServer({ env, logger: false });

    await instance.store.saveSession({
      callSid: 'CA_FAIL_1',
      sessionId: 'VX_FAIL_1',
      userPhone: '+14155550155',
      state: 'ACTIVE_PERSONA',
      activePersonaId: 'ja_yakuza',
      activeTtsProvider: 'ElevenLabs',
      englishQuestionMode: false,
      updatedAt: new Date().toISOString(),
    });

    const payload = new URLSearchParams({
      CallSid: 'CA_FAIL_1',
      HandoffData: JSON.stringify({ reasonCode: 'tts-failover', errorCode: '64111' }),
    }).toString();

    const res = await instance.app.inject({
      method: 'POST',
      url: '/twiml/action?attempt=1&ttsProvider=ElevenLabs',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('ttsProvider="Google"');
    expect(res.payload).toContain('ja-JP-Neural2-D');
    expect(res.payload).toContain('resumeSessionId" value="CA_FAIL_1"');
    expect(res.payload).not.toContain('<Failover>');
  });
});
