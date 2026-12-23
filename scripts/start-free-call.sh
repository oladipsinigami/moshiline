#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== MoshiLine Zero-Dollar (\$0) Live Browser Call Launcher ==="

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>=20) is required. Install it from https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js >=20 is required (found v$(node -p process.versions.node))." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: Python 3 is required. Install it from https://www.python.org/downloads/" >&2
  exit 1
fi

# 1. Create local venv & install $0 neural TTS + multilingual Whisper STT
if [ ! -d ".venv" ]; then
  echo "[1/5] Creating Python virtual environment (.venv)..."
  python3 -m venv .venv
fi

VENV_PY="$ROOT_DIR/.venv/bin/python3"
if ! "$VENV_PY" -c "import edge_tts, faster_whisper" >/dev/null 2>&1; then
  echo "[2/5] Installing free neural voice engines (edge-tts + faster-whisper)..."
  "$VENV_PY" -m pip install --quiet --upgrade pip
  "$VENV_PY" -m pip install --quiet edge-tts faster-whisper
else
  echo "[2/5] Voice engines already installed (edge-tts + faster-whisper)."
fi

# 2. Install Node deps & build
if [ ! -d "node_modules" ]; then
  echo "[3/5] Installing Node.js dependencies..."
  npm install
else
  echo "[3/5] Node.js dependencies ready."
fi

echo "[4/5] Building MoshiLine TypeScript server..."
npm run build

# 3. Optional free local Ollama LLM auto-detection
LLM_MODE="${LLM_PROVIDER:-mock}"
OLLAMA_MODEL_NAME="${OLLAMA_MODEL:-qwen2.5:3b}"
OLLAMA_PID=""

cleanup() {
  if [ -n "$OLLAMA_PID" ] && kill -0 "$OLLAMA_PID" >/dev/null 2>&1; then
    kill "$OLLAMA_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

if [ "$LLM_MODE" = "mock" ] && command -v ollama >/dev/null 2>&1; then
  if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "Starting local Ollama daemon..."
    ollama serve >/tmp/moshiline-ollama.log 2>&1 &
    OLLAMA_PID=$!
    for _ in $(seq 1 15); do
      if curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
  fi
  if curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    if ! ollama list 2>/dev/null | grep -q "$OLLAMA_MODEL_NAME"; then
      echo "Pulling free local multilingual model ($OLLAMA_MODEL_NAME)..."
      ollama pull "$OLLAMA_MODEL_NAME" || true
    fi
    if ollama list 2>/dev/null | grep -q "$OLLAMA_MODEL_NAME"; then
      LLM_MODE="ollama"
      echo "Using FREE local Ollama AI brain: $OLLAMA_MODEL_NAME"
    fi
  fi
fi

if [ "$LLM_MODE" = "mock" ]; then
  echo "Tip: Using \$0 mock brain. For free open-ended AI conversations, install Ollama (https://ollama.com) and run: ollama pull qwen2.5:3b"
fi

PORT="${PORT:-8080}"
URL="http://127.0.0.1:${PORT}/simulator"

echo "[5/5] Starting MoshiLine live voice server on ${URL} ..."

(
  for _ in $(seq 1 30); do
    if curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
      if command -v open >/dev/null 2>&1; then
        open "$URL" >/dev/null 2>&1 || true
      elif command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$URL" >/dev/null 2>&1 || true
      fi
      break
    fi
    sleep 0.5
  done
) &

exec env \
  PORT="$PORT" \
  LLM_PROVIDER="$LLM_MODE" \
  OLLAMA_MODEL="$OLLAMA_MODEL_NAME" \
  LOCAL_VOICE_ENABLED=true \
  LOCAL_VOICE_PYTHON="$VENV_PY" \
  CALLBACK_DELAY_SECONDS="${CALLBACK_DELAY_SECONDS:-4}" \
  node dist/index.js
