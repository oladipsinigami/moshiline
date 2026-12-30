FROM node:22-bookworm-slim

# Set INSTALL_LOCAL_WHISPER=true to bundle offline faster-whisper (requires >512MB RAM).
# Default false installs lightweight edge-tts only, fitting cleanly on Render Free Tier with Groq/OpenAI Whisper.
ARG INSTALL_LOCAL_WHISPER=false

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    LOCAL_VOICE_ENABLED=true \
    LOCAL_WHISPER_MODEL=base \
    LOCAL_VOICE_PYTHON=/opt/venv/bin/python3

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir edge-tts \
    && if [ "$INSTALL_LOCAL_WHISPER" = "true" ]; then \
         apt-get update && apt-get install -y --no-install-recommends ffmpeg \
         && rm -rf /var/lib/apt/lists/* \
         && /opt/venv/bin/pip install --no-cache-dir faster-whisper \
         && /opt/venv/bin/python3 -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8')"; \
       fi

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev

EXPOSE 8080

CMD ["node", "dist/index.js"]
