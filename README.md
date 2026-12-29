# MoshiLine

Maya studied Japanese on flashcards for 400 days, then froze the moment someone actually spoke to her in Tokyo. MoshiLine fixes that with a screen-free phone call: dial in, press **`1`** for **Takeshi (the Tokyo Yakuza Boss)**, get roasted and corrected mid-sentence in the **exact same ElevenLabs v4 voice**, and get called back 20 seconds later with a verified grammar ruling.

> Built for the **Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**.  
> 9 characters · 3 languages (Japanese, Spanish, Mandarin) · Zero screen required · MIT licensed.

---

## Try It Right Now

### 1. Live Judge Demo Trigger (Twilio PSTN)
- Hosted trigger URL: `https://<your-custom-domain>/demo` *(set `PUBLIC_BASE_URL` and deploy via [render.yaml](./render.yaml))*
- Dialable phone number: `<your-twilio-phone-number>` *(configure `POST https://<your-domain>/twiml` in Twilio Console)*

### 2. Zero-Dollar (`$0`) Live Browser Call on Your Machine
Practice live with your real microphone, full-duplex acoustic barge-in, neural voices for all 9 personas (`edge-tts`), and local multilingual Whisper STT (`faster-whisper`) — zero Twilio account or paid API keys required.

```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File .\scripts\start-free-call.ps1
```

```bash
# Mac / Linux
./scripts/start-free-call.sh
```

Or launch directly once installed:
```bash
node dist/index.js
```
Open `http://127.0.0.1:8080/simulator` (or `http://127.0.0.1:8080/demo`).

### Optional: Free Open-Ended AI Brain with Ollama (`$0`)
By default MoshiLine uses the instant `$0` `mock` brain. For free, open-ended multilingual AI conversations on your machine:
1. Install [Ollama](https://ollama.com) and run `ollama pull qwen2.5:3b`.
2. Re-run the launcher — it auto-detects Ollama and sets `LLM_PROVIDER=ollama OLLAMA_MODEL=qwen2.5:3b` (or set `OPENAI_BASE_URL` for LM Studio / Groq / Gemini OpenAI-compat / OpenRouter).

---

## Real Live PSTN vs. `$0` Local Simulator

| Layer | Live PSTN Deployment (`render.yaml` / Docker) | `$0` Local Simulator (`/simulator`) |
|---|---|---|
| **Telephony** | Real Twilio PSTN inbound & outbound calls (`POST /twiml`, `POST /twiml/callback`) | Local WebSocket simulating Twilio Conversation Relay frames |
| **STT** | Deepgram (`nova-3-general` for `en-US`/`ja-JP`/`es-ES`; `nova-2-general` for `zh-CN`) | Local `faster-whisper` (`base`) via `scripts/voice_worker.py` |
| **TTS** | ElevenLabs `v4` / `v4_turbo` native (with `<Failover>` to Google / Amazon Polly) | Neural `edge-tts` voices per persona (browser TTS fallback) |
| **Backchannel & Echo** | Twilio `ignoreBackchannel="true"` + `echoPromptFiltering="true"` | Local pre-roll VAD + optional Echo Guard toggle |
| **LLM Brain** | OpenAI `gpt-4o` or Anthropic Claude (`LLM_PROVIDER=openai\|anthropic`) | Instant deterministic `mock` brain (or optional local Ollama `qwen2.5:3b`) |
| **State & Callbacks** | Redis (`ioredis`) + real outbound `calls.create()` callback | In-memory store + simulated incoming callback screen |

---

## Twilio Conversation Relay 2026 Stack Map

| 2026 Capability | Why It Matters | Where It Lives |
|---|---|---|
| `ignoreBackchannel="true"` | Filters short learner fillers (`"uh-huh"`, `"yeah"`, `"okay"`) so they don't cut off the tutor mid-sentence | [src/routes/twiml.ts](./src/routes/twiml.ts), [src/fsm/sessionFsm.ts](./src/fsm/sessionFsm.ts) |
| `echoPromptFiltering="true"` | Prevents synthesized agent audio from bleeding back as a false barge-in interrupt | [src/routes/twiml.ts](./src/routes/twiml.ts) |
| `applicationReconnect="true"` | Buffers & replays WebSocket events across container restarts without dropping live calls | [src/routes/twiml.ts](./src/routes/twiml.ts) |
| ElevenLabs `v4` / `v4_turbo` + audio tags | Same-voice bilingual switching (`en-US` + target) with `[slowly]` / `[gruff]` inline tags (zero numeric speed != `1.0`) | [src/config/personas.ts](./src/config/personas.ts), [src/llm/sanitizer.ts](./src/llm/sanitizer.ts) |
| Mandarin `cmn-CN` / `zh-CN` split | Decouples TTS (`cmn-CN`) from Deepgram STT (`zh-CN` / `nova-2-general`) to prevent `64101`/`64106` errors | [src/routes/twiml.ts](./src/routes/twiml.ts), [src/fsm/sessionFsm.ts](./src/fsm/sessionFsm.ts) |
| `events="config-updated speaker-events tokens-played"` | Correlates closing script `agentSpeaking: on -> off` + PSTN tail before sending `end` + `handoffData` | [src/routes/ws.ts](./src/routes/ws.ts), [src/callback/worker.ts](./src/callback/worker.ts) |
| `<Failover>` + `64111`/`64112` guard | Seamless fallback to Google / Amazon Polly mid-call if primary TTS errors twice | [src/routes/twiml.ts](./src/routes/twiml.ts), [src/routes/ws.ts](./src/routes/ws.ts) |
| Per-persona `turnDetection` | Custom `turnMinSilence`, `speechTimeout`, and `eotThreshold` tuned per character cadence | [src/config/personas.ts](./src/config/personas.ts) |

---

## Architecture

```mermaid
flowchart LR
    Caller["PSTN Caller / Browser Phone"] -->|"Voice + DTMF"| Twilio["Twilio Conversation Relay\n(Deepgram STT + ElevenLabs v4/v4_turbo)"]
    Twilio -->|"POST /twiml\nPOST /twiml/action"| Server["Fastify + TypeScript Server"]
    Twilio <-->|"WSS /ws\n(setup/prompt/dtmf/interrupt/config/text/end)"| Server
    Server --> FSM["Deterministic 9-Persona FSM\n+ SegmentStreamParser"]
    FSM --> LLM["LLM Toggle\nOpenAI gpt-4o | Anthropic Claude | Ollama | Mock"]
    FSM --> Store["StateStore\nRedis (ioredis) -> In-Memory Fallback"]
    FSM --> Worker["Resilient Callback Worker\nCurated Grammar KB + Verifier"]
    Worker -->|"Twilio REST calls.create()"| Twilio
    Twilio -.->|"Fallback on 64111/64112"| Backup["Google / Amazon Polly TTS"]
```

### Core Engineering Highlights
- **Flagship Hook — Same-Voice Bilingual Correction:** Every caller turn is evaluated for grammar errors (e.g., `"Watashi wa no desu desu"`) and register mismatches (`です/ます` vs Yakuza rough plain form, `tú` vs `usted`, `你` vs `您`). Using Conversation Relay's per-reply `lang="en-US"` tag and syncing the active persona's ElevenLabs voice across both languages, Takeshi explains *why* in English and models the clean native correction in a **single streaming pass** with zero leaked markup.
- **Anti-Hallucination Async Callback Loop:** Nuanced grammar questions trigger `trigger_verified_callback`: the NPC speaks the closing script (`interruptible: false`), waits for `speaker-events` `off` + tail buffer, hangs up cleanly via `end` + `handoffData`, checks the rule against a curated KB + verifier LLM, waits `CALLBACK_DELAY_SECONDS`, and dials the caller back with exponential retry backoff and Redis-backed recovery.
- **Memory-Native Calls:** Canonical `userPhone` (`direction === 'inbound' ? from : to`) prevents outbound callback memory corruption and powers returning-caller greetings with recent corrections.

---

## The 9-Persona Matrix & 3×3 DTMF Keypad

| Key | ID | Name | Language | Register | TTS / STT | Turn Detection (`minSilence / timeout / eot`) |
|---|---|---|---|---|---|---|
| `1` | `ja_yakuza` | **Takeshi** | Japanese | Yakuza / Rough Authority | `ja-JP` / `ja-JP` (`nova-3-general`) | `450ms / 2000ms / 0.78` |
| `2` | `ja_standard` | **Haruka** | Japanese | Polite (`です/ます`) | `ja-JP` / `ja-JP` (`nova-3-general`) | `650ms / 2300ms / 0.82` |
| `3` | `ja_slang` | **Ren** | Japanese | Shibuya Youth Slang | `ja-JP` / `ja-JP` (`nova-3-general`) | `350ms / 1800ms / 0.75` |
| `4` | `es_pana` | **Mateo** | Spanish | El Pana (Street Slang) | `es-ES` / `es-ES` (`nova-3-general`) | `350ms / 1800ms / 0.75` |
| `5` | `es_ejecutivo` | **Elena** | Spanish | El Ejecutivo (Formal `Usted`) | `es-ES` / `es-ES` (`nova-3-general`) | `650ms / 2300ms / 0.82` |
| `6` | `es_socio` | **Carlos** | Spanish | El Socio (Casual Peer) | `es-ES` / `es-ES` (`nova-3-general`) | `500ms / 2100ms / 0.80` |
| `7` | `zh_elder` | **Master Lin** | Mandarin | Wise Elder (Traditional) | `cmn-CN` / `zh-CN` (`nova-2-general`) | `800ms / 2600ms / 0.85` |
| `8` | `zh_pro` | **Mei** | Mandarin | Young Professional | `cmn-CN` / `zh-CN` (`nova-2-general`) | `550ms / 2200ms / 0.80` |
| `9` | `zh_youth` | **Xiao Bao** | Mandarin | Child / Youth | `cmn-CN` / `zh-CN` (`nova-2-general`) | `500ms / 2100ms / 0.78` |
| `*` | — | Lobby Menu | English | Return to persona selector | `en-US` | `500ms / 2100ms / 0.80` |
| `0` | — | English Turn | English | Temporarily switches STT to `en-US` for 1 turn | `en-US` | — |
| `#` | — | Repeat Slower | Target | Replays last target phrase prefixed with `[slowly]` | Target | — |

---

## Deploying Live with Twilio (Render Blueprint)

1. Push this repo to GitHub (public, MIT licensed).
2. On [Render](https://render.com), choose **New → Blueprint** and point it to [`render.yaml`](./render.yaml) (deploys the Docker container with `healthCheckPath: /health`, `ELEVENLABS_MODEL=v4_turbo`, and `TWILIO_VALIDATE_SIGNATURE=true`).
3. Fill in the `sync: false` secrets: `PUBLIC_BASE_URL`, `OPENAI_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `REDIS_URL`, and `DEMO_ACCESS_CODE`.
4. Attach a custom domain to the Render service and update `PUBLIC_BASE_URL=https://<your-domain>`.
5. In Twilio Console:
   - Accept the **Predictive and Generative AI/ML Features Addendum** (*Voice → Settings → Privacy & Security*).
   - Under **Phone Numbers → Active Numbers**, set **A Call Comes In** to `POST https://<your-domain>/twiml`.
   - Enable **Conversation Relay Insights** to review live-call latency & waveform timelines after test calls.

---

### Twilio Free Trial + WebRTC Setup (Zero Upgrade Required)
Using a free Twilio trial account? Wire **Twilio Voice JS SDK (`@twilio/voice-sdk`)** so any caller worldwide can dial directly into live **Twilio Conversation Relay** from `/demo` without verified-caller-ID blocks:
1. Copy `TWILIO_ACCOUNT_SID` (and `TWILIO_AUTH_TOKEN` + trial `TWILIO_PHONE_NUMBER` if also testing PSTN) from your Twilio Console dashboard.
2. In **Account → API keys & tokens**, create a **Standard** API key and copy `TWILIO_API_KEY` (`SK...`) and `TWILIO_API_SECRET`.
3. In **Voice → Manage → TwiML Apps**, create an app pointing **Voice Request URL** to `POST https://<your-domain>/twiml` and copy `TWILIO_TWIML_APP_SID` (`AP...`).
4. Paste those values into `.env` (or Render secrets) and open `/demo` — the **Twilio WebRTC** tab activates automatically with live DTMF (`1–9`, `*`, `0`, `#`), mute, and incoming callback support.

---

## Scripts

- `npm run dev` — Start server with live reload (`tsx watch`)
- `npm run typecheck` — Run strict TypeScript type checking
- `npm run build` — Compile to `dist/`
- `npm start` — Run compiled production server
- `npm test` — Run all Vitest unit and WebSocket integration suites
- `npm run sim:cli` — CLI simulator

## License

MIT License — see [LICENSE](./LICENSE).
