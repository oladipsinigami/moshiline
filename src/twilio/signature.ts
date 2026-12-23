import type { FastifyRequest } from 'fastify';
import twilio from 'twilio';
import type { AppEnv } from '../config/env.js';

function getBaseUrl(env: AppEnv, req: FastifyRequest): string {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0].trim()
      : req.protocol || 'http';
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host ?? `localhost:${env.PORT}`;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : `localhost:${env.PORT}`;
  return `${proto}://${host}`;
}

function getWsBaseUrl(env: AppEnv, req: FastifyRequest): string {
  const httpBase = getBaseUrl(env, req);
  return httpBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
}

/**
 * Validates Twilio X-Twilio-Signature on HTTP POST webhooks.
 * Uses canonical PUBLIC_BASE_URL + exact raw URL/query and untrimmed POST body values
 * so reverse proxies (ngrok, Railway, Fly, Render) do not cause false-negative rejections.
 */
export function validateTwilioHttpSignature(env: AppEnv, req: FastifyRequest): boolean {
  if (!env.TWILIO_VALIDATE_SIGNATURE) return true;
  if (!env.TWILIO_AUTH_TOKEN) return false;

  const signature = req.headers['x-twilio-signature'];
  if (typeof signature !== 'string' || signature.length === 0) return false;

  const url = `${getBaseUrl(env, req)}${req.raw.url ?? req.url}`;
  const params: Record<string, string> = {};
  if (req.body && typeof req.body === 'object') {
    for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
      if (v !== undefined && v !== null) {
        params[k] = String(v);
      }
    }
  }

  return twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, url, params);
}

/**
 * Validates Twilio X-Twilio-Signature on Conversation Relay WebSocket upgrade handshake.
 * Tests both the exact URL and trailing-slash variant per Twilio security guidance.
 */
export function validateTwilioWsSignature(env: AppEnv, req: FastifyRequest): boolean {
  if (!env.TWILIO_VALIDATE_SIGNATURE) return true;
  if (!env.TWILIO_AUTH_TOKEN) return false;

  const signature = req.headers['x-twilio-signature'];
  if (typeof signature !== 'string' || signature.length === 0) return false;

  const rawPath = req.raw.url ?? req.url;
  const primaryUrl = `${getWsBaseUrl(env, req)}${rawPath}`;
  if (twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, primaryUrl, {})) {
    return true;
  }

  const altUrl = primaryUrl.endsWith('/') ? primaryUrl.slice(0, -1) : `${primaryUrl}/`;
  return twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, altUrl, {});
}
