#!/usr/bin/env python3
"""Persistent NDJSON-over-stdin/stdout voice worker for MoshiLine /simulator.

Provides:
  - ping: readiness check
  - tts:  neural speech synthesis via edge-tts (MP3 base64)
  - stt:  local multilingual speech-to-text via faster-whisper

All protocol responses are written strictly as single-line JSON to stdout.
Any diagnostic logging or warnings are redirected to stderr.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import sys
import tempfile
import time
import warnings
from typing import Any, Dict, Optional

warnings.filterwarnings("ignore")

# Redirect non-protocol chatter (e.g. HF/ctranslate2 logs) to stderr
_PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr

try:
    import edge_tts  # type: ignore
except Exception as exc:  # pragma: no cover
    edge_tts = None
    _EDGE_IMPORT_ERROR = str(exc)
else:
    _EDGE_IMPORT_ERROR = None

_whisper_models: Dict[str, Any] = {}
_tts_semaphore: Optional[asyncio.Semaphore] = None


def _get_tts_semaphore() -> asyncio.Semaphore:
    global _tts_semaphore
    if _tts_semaphore is None:
        _tts_semaphore = asyncio.Semaphore(2)
    return _tts_semaphore


def _emit(payload: Dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False)
    _PROTOCOL_OUT.write(line + "\n")
    _PROTOCOL_OUT.flush()


def _get_whisper_model(model_name: str) -> Any:
    key = (model_name or "base").strip() or "base"
    if key not in _whisper_models:
        from faster_whisper import WhisperModel  # type: ignore

        threads = max(1, min(os.cpu_count() or 4, 8))
        _whisper_models[key] = WhisperModel(
            key,
            device="cpu",
            compute_type="int8",
            cpu_threads=threads,
        )
    return _whisper_models[key]


async def _handle_tts(req: Dict[str, Any]) -> Dict[str, Any]:
    if edge_tts is None:
        raise RuntimeError(f"edge-tts is not installed: {_EDGE_IMPORT_ERROR}")

    text = str(req.get("text") or "").strip()
    if not text:
        raise ValueError("Missing text for TTS")

    voice = str(req.get("voice") or "en-US-AndrewNeural").strip()
    rate = str(req.get("rate") or "+0%").strip()
    pitch = str(req.get("pitch") or "+0Hz").strip()

    async def _synthesize_once() -> bytearray:
        communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
        chunks = bytearray()
        async for chunk in communicate.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                chunks.extend(chunk["data"])
        if not chunks:
            raise RuntimeError(f"edge-tts returned empty audio for voice {voice}")
        return chunks

    last_err: Optional[Exception] = None
    async with _get_tts_semaphore():
        for attempt in range(2):
            try:
                chunks = await asyncio.wait_for(_synthesize_once(), timeout=6.5)
                return {
                    "ok": True,
                    "audioBase64": base64.b64encode(bytes(chunks)).decode("ascii"),
                    "contentType": "audio/mpeg",
                    "voice": voice,
                }
            except Exception as exc:
                last_err = exc
                if attempt == 0:
                    await asyncio.sleep(0.25)

    raise RuntimeError(str(last_err or f"edge-tts failed for voice {voice}"))


def _decode_to_16k_f32(path: str) -> Any:
    import numpy as np  # type: ignore

    if path.lower().endswith(".wav"):
        try:
            import wave

            with wave.open(path, "rb") as wf:
                if (
                    wf.getnchannels() == 1
                    and wf.getsampwidth() == 2
                    and wf.getframerate() == 16000
                ):
                    raw = wf.readframes(wf.getnframes())
                    if not raw:
                        return np.zeros(0, dtype=np.float32)
                    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        except Exception:
            pass

    import av  # type: ignore

    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    chunks = []
    with av.open(path, mode="r") as container:
        for frame in container.decode(audio=0):
            for out_frame in resampler.resample(frame):
                chunks.append(out_frame.to_ndarray().reshape(-1))
        for out_frame in resampler.resample(None):
            chunks.append(out_frame.to_ndarray().reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


def _run_stt_sync(req: Dict[str, Any]) -> Dict[str, Any]:
    audio_b64 = req.get("audioBase64")
    if not audio_b64:
        raise ValueError("Missing audioBase64 for STT")

    raw_bytes = base64.b64decode(audio_b64)
    if len(raw_bytes) == 0:
        return {"ok": True, "text": "", "language": None, "durationMs": 0}

    ext = str(req.get("ext") or ".webm").strip() or ".webm"
    if not ext.startswith("."):
        ext = "." + ext

    raw_lang = req.get("language")
    lang_or_none: Optional[str] = None
    if isinstance(raw_lang, str):
        norm = raw_lang.strip().lower()
        if norm and norm != "auto":
            lang_or_none = norm.split("-")[0]

    initial_prompt = req.get("initialPrompt")
    if not isinstance(initial_prompt, str) or not initial_prompt.strip():
        initial_prompt = None

    model_name = str(req.get("model") or "base").strip() or "base"

    t0 = time.monotonic()
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
            tmp.write(raw_bytes)
            tmp_path = tmp.name

        audio_np = _decode_to_16k_f32(tmp_path)
        if len(audio_np) < 800:  # < 50ms of audio
            return {"ok": True, "text": "", "language": lang_or_none, "durationMs": int((time.monotonic() - t0) * 1000)}

        model = _get_whisper_model(model_name)
        segments, info = model.transcribe(
            audio_np,
            language=lang_or_none,
            initial_prompt=initial_prompt,
            beam_size=1,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 300},
            without_timestamps=True,
            condition_on_previous_text=False,
        )
        text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip()).strip()
        duration_ms = int((time.monotonic() - t0) * 1000)
        return {
            "ok": True,
            "text": text,
            "language": getattr(info, "language", lang_or_none),
            "durationMs": duration_ms,
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _warmup_sync(req: Dict[str, Any]) -> Dict[str, Any]:
    model_name = str(req.get("model") or "base").strip() or "base"
    t0 = time.monotonic()
    _get_whisper_model(model_name)
    load_ms = int((time.monotonic() - t0) * 1000)
    return {
        "ok": True,
        "whisperLoaded": True,
        "model": model_name,
        "loadMs": load_ms,
    }


async def _dispatch(req: Dict[str, Any]) -> None:
    req_id = req.get("id")
    cmd = str(req.get("cmd") or "").strip().lower()
    try:
        if cmd == "ping":
            result: Dict[str, Any] = {
                "ok": True,
                "whisperLoaded": len(_whisper_models) > 0,
                "edgeTtsAvailable": edge_tts is not None,
            }
        elif cmd == "warmup":
            result = await asyncio.to_thread(_warmup_sync, req)
        elif cmd == "tts":
            result = await _handle_tts(req)
        elif cmd == "stt":
            result = await asyncio.to_thread(_run_stt_sync, req)
        else:
            result = {"ok": False, "error": f"Unknown command: {cmd}"}
    except Exception as exc:
        result = {"ok": False, "error": str(exc)}

    result["id"] = req_id
    _emit(result)


async def main() -> None:
    loop = asyncio.get_running_loop()
    tasks = set()

    def read_line() -> str:
        return sys.stdin.readline()

    while True:
        line = await loop.run_in_executor(None, read_line)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            _emit({"id": None, "ok": False, "error": f"Invalid JSON: {exc}"})
            continue
        task = asyncio.create_task(_dispatch(req))
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
