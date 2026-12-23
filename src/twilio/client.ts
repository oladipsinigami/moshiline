import { EventEmitter } from 'node:events';
import twilio from 'twilio';
import type { AppEnv } from '../config/env.js';
import type { PersonaId } from '../config/personas.js';

export type SimBusEvent =
  | {
      type: 'simulated_callback_ring';
      jobId: string;
      callerId: string;
      personaId: PersonaId;
      topic: string;
      ruleSummary: string;
      timestamp: string;
    }
  | {
      type: 'callback_status';
      jobId: string;
      callerId: string;
      status: string;
      attempts: number;
      detail?: string;
      timestamp: string;
    }
  | {
      type: 'telemetry';
      callSid: string;
      callerId: string;
      event: string;
      data: Record<string, unknown>;
      timestamp: string;
    };

export class SimEventBus extends EventEmitter {
  publish(event: SimBusEvent): void {
    this.emit('event', event);
  }

  subscribe(listener: (event: SimBusEvent) => void): () => void {
    this.on('event', listener);
    return () => this.off('event', listener);
  }
}

export interface PlaceCallParams {
  to: string;
  url: string;
  statusCallback: string;
  timeLimitSeconds?: number;
  simMeta?: {
    jobId: string;
    personaId: PersonaId;
    topic: string;
    ruleSummary: string;
  };
}

export interface PlaceCallResult {
  callSid: string;
  mode: 'twilio' | 'simulated';
}

export interface OutboundDispatcher {
  placeOutboundCall(params: PlaceCallParams): Promise<PlaceCallResult>;
}

export class TwilioOutboundDispatcher implements OutboundDispatcher {
  private env: AppEnv;
  private simBus: SimEventBus;
  private client: ReturnType<typeof twilio> | null = null;

  constructor(env: AppEnv, simBus: SimEventBus) {
    this.env = env;
    this.simBus = simBus;
    if (env.isTwilioConfigured && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
      this.client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
    }
  }

  async placeOutboundCall(params: PlaceCallParams): Promise<PlaceCallResult> {
    const client = this.client;
    const isSimulatedTarget =
      params.to.startsWith('sim:') || !client || !this.env.TWILIO_PHONE_NUMBER;

    if (isSimulatedTarget || !client) {
      const simCallSid = `CA_SIM_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      if (params.simMeta) {
        this.simBus.publish({
          type: 'simulated_callback_ring',
          jobId: params.simMeta.jobId,
          callerId: params.to,
          personaId: params.simMeta.personaId,
          topic: params.simMeta.topic,
          ruleSummary: params.simMeta.ruleSummary,
          timestamp: new Date().toISOString(),
        });
      }
      return { callSid: simCallSid, mode: 'simulated' };
    }

    const call = await client.calls.create({
      to: params.to,
      from: this.env.TWILIO_PHONE_NUMBER!,
      url: params.url,
      method: 'POST',
      statusCallback: params.statusCallback,
      statusCallbackMethod: 'POST',
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      timeLimit: params.timeLimitSeconds ?? this.env.OUTBOUND_CALL_TIME_LIMIT_SECONDS,
    });

    return { callSid: call.sid, mode: 'twilio' };
  }
}
