# MoshiLine

Maya studied Japanese on flashcards for 400 days, then froze the moment someone actually spoke to her in Tokyo — and millions of learners are forced to study through English instead of their own native language. MoshiLine fixes both with a screen-free phone call: dial in, press **`1`** for **Takeshi (the Tokyo Yakuza Boss)**, get roasted and corrected mid-sentence in the **exact same ElevenLabs v4 voice** in **any of 15 native coaching languages**, and get called back 20 seconds later with a verified grammar ruling.

> Built for the **Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**.  
> 9 characters · 3 target languages (Japanese, Spanish, Mandarin) · **15 native coaching languages** · Zero screen required · MIT licensed.

<p align="center">
  <img src="docs/simulator-ui.png" alt="MoshiLine Roasted Cocoa & Tangerine Browser Phone Simulator" width="46%" />
  &nbsp;&nbsp;
  <img src="docs/demo-ui.png" alt="MoshiLine Judge Demo Dialer Console" width="50%" />
</p>

---

## Try It Right Now

### 1. Live Judge Demo Trigger (Twilio PSTN / WebRTC)
- Hosted trigger URL: `https://<your-domain>/demo` *(deploy in 3 minutes via [`render.yaml`](./render.yaml) — free tier ready)*
- Dialable phone number: `<your-twilio-phone-number>` *(configure `POST https://<your-domain>/twiml` in Twilio Console)*

### 2. Zero-Dollar (`$0`) Live Browser Call on Your Machine
Practice live with your real microphone, full-duplex acoustic barge-in, adaptive noise floor + peak-energy VAD gate, neural voices for all 9 personas and 15 coaching languages (`edge-tts`), and fast multilingual Whisper STT (`groq-whisper` or local `faster-whisper`).

```powershell
# Windows PowerShell (1 command — installs everything automatically)
irm https://raw.githubusercontent.com/oladipsinigami/moshiline/main/scripts/setup-pc.ps1 | iex
```
Installs any missing prerequisites via `winget` (**Git**, **Node.js LTS**, **Python 3.12**, and optional **Ollama**), clones MoshiLine into `$HOME\moshiline`, installs `edge-tts` + `faster-whisper`, builds the server, starts it on `http://127.0.0.1:8080/simulator`, and opens your browser automatically.

If you already cloned the repo:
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

---

## 15 Native Coaching Languages

Learners pick **both** who they practice with (`9` personas across Japanese, Spanish, and Mandarin) **and** the language they want explanations, register coaching, keypad prompts, and verified callbacks delivered in — before dialing or live mid-call:

`English` · `English (Nigeria)` · `Français` · `Español` · `Português` · `Deutsch` · `हिन्दी` · `العربية` · `中文` · `日本語` · `한국어` · `Italiano` · `Türkçe` · `Kiswahili` · `Bahasa Indonesia`

- Verified gender-matched Microsoft `edge-tts` neural voices (`fr-FR-YvesNeural`, `en-NG-EzinneNeural`, `hi-IN-MadhurNeural`, etc.) in `/simulator` and multilingual ElevenLabs `v4` / `v4_turbo` voices on Twilio.
- Zero duplicate Twilio language-code collisions even when coaching language matches the target language family (for example, Japanese coaching with Haruka or Mandarin coaching with Master Lin).
- Query supported options anytime via `GET /api/languages`.

---

## Real Live PSTN vs. `$0` Browser Phone

| Layer | Live PSTN Deployment (`render.yaml` / Docker) | `$0` Browser Phone (`/simulator`) |
|---|---|---|
| **Telephony** | Real Twilio PSTN inbound & outbound calls (`POST /twiml`, `POST /twiml/callback`) | Full-duplex WebSocket simulating Twilio Conversation Relay frames |
| **STT** | Deepgram (`nova-3-general` for `en-US`/`ja-JP`/`es-ES`; `nova-2-general` for `zh-CN`) | Groq `whisper-large-v3-turbo` (`$0` tier) or local `faster-whisper` (`base`) |
| **TTS** | ElevenLabs `v4` / `v4_turbo` native (with `<Failover>` to Google / Amazon Polly) | Gender-matched `edge-tts` neural voices across all 9 personas × 15 coaching languages |
| **Backchannel & Echo** | Twilio `ignoreBackchannel="true"` + `echoPromptFiltering="true"` | Adaptive pre-roll VAD + peak-energy silence gate + Whisper hallucination guard |
| **LLM Brain** | OpenAI `gpt-4o`, Anthropic Claude, or Groq `qwen/qwen3.8-27b` | Groq `qwen/qwen3.8-27b` (`$0` tier), local Ollama (`qwen2.5:3b`), or instant `mock` brain |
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

## Deploy Free (`$0`) on Render in 3 Minutes

1. Push this repo to GitHub (public, MIT licensed).
2. On [Render](https://render.com), click **New → Blueprint**, select this repo, and confirm [`render.yaml`](./render.yaml) (`plan: free`, lightweight Docker build with `edge-tts` + Groq/OpenAI Whisper).
3. Paste the `sync: false` secrets:
   - **Required now (`$0` browser phone):** `OPENAI_BASE_URL=https://api.groq.com/openai/v1`, `OPENAI_API_KEY=<your-free-groq-key>`, and `PUBLIC_BASE_URL=https://<your-render-url>`.
   - **Add once Twilio is active:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` (plus `TWILIO_API_KEY`, `TWILIO_API_SECRET`, `TWILIO_TWIML_APP_SID` for WebRTC), `REDIS_URL`, `DEMO_ACCESS_CODE`, and flip `TWILIO_VALIDATE_SIGNATURE=true`.
4. *(Optional)* Attach a custom domain in Render and update `PUBLIC_BASE_URL=https://<your-domain>`.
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
