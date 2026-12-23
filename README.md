# MoshiLine — The Voice-First Multilingual Language Tutor NPC

> Built for the **Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**.

A screen-free, phone-native interactive language tutor powered by **Twilio Conversation Relay**. Dial in to practice **Japanese**, **Spanish**, or **Mandarin Chinese** with 9 distinct NPC personas governed by a strict deterministic state machine—featuring **automatic real-time bilingual English correction**, **same-voice ElevenLabs v4 TTS switching**, **tuned Turn Detection & barge-in**, **caller memory**, and an **anti-hallucination async callback loop**.

---

## Zero-Dollar (\$0) Live Browser Call on Your Machine

Practice **live with your real microphone, full-duplex acoustic barge-in, neural voices for all 9 personas (`edge-tts`), and local multilingual Whisper STT (`faster-whisper`)** — zero Twilio account or paid API keys required.

### Mac / Linux (1 command)
```bash
./scripts/start-free-call.sh
```

### Windows PowerShell (1 command — installs everything automatically)
```powershell
irm https://raw.githubusercontent.com/oladipsinigami/moshiline/main/scripts/setup-pc.ps1 | iex
```
Installs any missing prerequisites via `winget` (**Git**, **Node.js LTS**, **Python 3.12**, and optional **Ollama**), clones MoshiLine into `$HOME\moshiline`, installs `edge-tts` + `faster-whisper`, builds the server, starts it on `http://127.0.0.1:8080/simulator`, and opens your browser automatically.

If you already cloned the repo:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-free-call.ps1
```

Each launcher creates `.venv`, installs `edge-tts` + `faster-whisper`, installs Node packages if missing, builds `dist/`, starts MoshiLine on `http://127.0.0.1:8080/simulator`, and opens your browser automatically.

### Optional: Free Open-Ended AI Brain with Ollama (`$0`)
By default, MoshiLine uses the instant `$0` `mock` brain. For **free, open-ended multilingual AI conversations** on your laptop:
1. Install [Ollama](https://ollama.com) and run `ollama pull qwen2.5:3b` (free multilingual model supporting English, Japanese, Spanish, and Mandarin).
2. Re-run the launcher — it automatically detects Ollama and sets `LLM_PROVIDER=ollama OLLAMA_MODEL=qwen2.5:3b` (or set `OPENAI_BASE_URL` for LM Studio / Groq / Gemini OpenAI-compat / OpenRouter).

---

## Architecture

```mermaid
flowchart LR
    Caller["PSTN Caller / Browser Sim"] -->|"Voice + DTMF"| Twilio["Twilio Conversation Relay\n(Deepgram STT + ElevenLabs v4 TTS)"]
    Twilio -->|"POST /twiml\nPOST /twiml/action"| Server["Fastify + TypeScript Server"]
    Twilio <-->|"WSS /ws\n(setup/prompt/dtmf/interrupt/config/text/end)"| Server
    Server --> FSM["Deterministic 9-Persona FSM\n+ SegmentStreamParser"]
    FSM --> LLM["LLM Toggle\nOpenAI GPT-4o | Anthropic Claude | Mock"]
    FSM --> Store["StateStore\nRedis (ioredis) -> In-Memory Fallback"]
    FSM --> Worker["Resilient Callback Worker\nCurated Grammar KB + Verifier"]
    Worker -->|"Twilio REST calls.create()"| Twilio
    Twilio -.->|"Fallback on 64111/64112"| Backup["Google / Amazon Polly TTS"]
```

### Key Engineering Highlights
- **Native ElevenLabs v4 via Conversation Relay** (zero OpenAI Audio API in TTS path), with **Google / Amazon Polly** backup declared in TwiML `<Failover>` and guarded mid-call by WebSocket `64111`/`64112` error handling.
- **Automatic Real-Time Bilingual Correction:** Every caller turn is evaluated for grammar mistakes (e.g., `"Watashi wa no desu desu"`) and register mismatches (`tú` vs `usted`, `です/ます` vs Yakuza rough plain form, `你` vs `您`). Using Conversation Relay's per-reply `lang="en-US"` tag and syncing the active persona's ElevenLabs v4 voice onto both languages, the NPC explains *why* in English and models the clean correction in native-accented Japanese/Spanish/Mandarin—**in a single LLM streaming pass** with zero leaked markup.
- **Mandarin Language Split:** Decouples TTS (`cmn-CN`) from STT (`zh-CN` / Deepgram `nova-2-general`) while `en-US`, `ja-JP`, and `es-ES` run Deepgram `nova-3-general`.
- **Anti-Hallucination Async Callback Loop:** Nuanced grammar questions trigger `trigger_verified_callback`: the NPC speaks the Call Back Script (`interruptible: false`), waits for `agentSpeaking: off` + PSTN tail buffer, hangs up cleanly via `end` + `handoffData`, researches the rule against a curated KB + verifier LLM, waits `CALLBACK_DELAY_SECONDS` *after* hangup, and dials the caller back with exponential retry backoff and Redis-backed recovery.
- **Memory-Native Calls:** Canonical `userPhone` (`direction === 'inbound' ? from : to`) prevents outbound callback memory corruption and powers personalized `"Welcome back!"` greetings with recent corrections and rolling call summaries.

---

## The 9-Persona Matrix & 1-Key 3×3 DTMF Keypad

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

## Quick Start ($0 Local Mode — No Twilio Credit Required)

```bash
cp .env.example .env
npm install
npm run dev
```

Open:
- **Browser Simulator:** `http://localhost:8080/simulator`
- **Judge Demo Trigger UI:** `http://localhost:8080/demo` (access code: `moshiline-demo`)
- **CLI Simulator:** `npm run sim:cli`

Try clicking **Start Call**, pressing **`2`** (Haruka) or **`1`** (Takeshi), then clicking **Test Correction: `"Watashi wa no desu desu"`** or **Trigger Callback: `"wa vs ga difference?"`**.

---

## Connecting Live Twilio Voice

1. Upgrade a Twilio account and accept the **Predictive and Generative AI/ML Features Addendum** under *Console → Communications → Voice → Settings → Privacy & Security*.
2. Expose your server over HTTPS (e.g., `ngrok http 8080` or deploy to Fly/Railway/Render).
3. Set in `.env`:
   - `PUBLIC_BASE_URL=https://<your-domain>`
   - `LLM_PROVIDER=openai` (with `OPENAI_API_KEY`) or `LLM_PROVIDER=anthropic` (with `ANTHROPIC_API_KEY`)
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`
   - `TWILIO_VALIDATE_SIGNATURE=true`
   - Optional: `REDIS_URL=redis://...` (automatically falls back to in-memory if unset)
4. In Twilio Console → **Phone Numbers → Active Numbers**, set **A Call Comes In** to `POST https://<your-domain>/twiml`.

---

## Scripts

- `npm run dev` — Start server with live reload (`tsx watch`)
- `npm run typecheck` — Run strict TypeScript type checking
- `npm run build` — Compile to `dist/`
- `npm start` — Run compiled production server
- `npm test` — Run all Vitest unit and WebSocket integration suites

## License

MIT License — see [LICENSE](./LICENSE).
