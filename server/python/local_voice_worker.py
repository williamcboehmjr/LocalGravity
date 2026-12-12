import base64
import ctypes
import json
import os
import sys
import tempfile

os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("MKL_NUM_THREADS", "4")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")
os.environ.setdefault("ORT_NUM_THREADS", "4")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

if sys.platform == "win32":
    try:
        BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
        handle = ctypes.windll.kernel32.GetCurrentProcess()
        ctypes.windll.kernel32.SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS)
    except Exception:
        pass

import numpy as np

KOKORO_MODEL = os.environ.get(
    "LG_KOKORO_MODEL", r"E:\Github\Models\asr\kokoro\kokoro-v1.0.onnx"
)
KOKORO_VOICES = os.environ.get(
    "LG_KOKORO_VOICES", r"E:\Github\Models\asr\kokoro\voices-v1.0.bin"
)
WHISPER_DIR = os.environ.get(
    "LG_WHISPER_DIR", r"E:\Github\Models\asr\whisper"
)
WHISPER_MODEL = os.environ.get("LG_WHISPER_MODEL", "base.en")

_stt_model = None
_tts_model = None


def get_stt():
    global _stt_model
    if _stt_model is None:
        from faster_whisper import WhisperModel

        os.makedirs(WHISPER_DIR, exist_ok=True)
        _stt_model = WhisperModel(
            WHISPER_MODEL,
            device="cpu",
            compute_type="int8",
            cpu_threads=4,
            num_workers=1,
            download_root=WHISPER_DIR,
        )
    return _stt_model


def get_tts():
    global _tts_model
    if _tts_model is None:
        from kokoro_onnx import Kokoro
        import onnxruntime as ort

        sess_options = ort.SessionOptions()
        sess_options.intra_op_num_threads = 4
        sess_options.inter_op_num_threads = 1
        try:
            sess_options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        except Exception:
            pass

        if hasattr(Kokoro, "from_session"):
            try:
                sess = ort.InferenceSession(
                    KOKORO_MODEL,
                    sess_options=sess_options,
                    providers=["CPUExecutionProvider"],
                )
                _tts_model = Kokoro.from_session(sess, KOKORO_VOICES)
                return _tts_model
            except Exception:
                pass

        _tts_model = Kokoro(KOKORO_MODEL, KOKORO_VOICES)
    return _tts_model


def resample_linear(samples: np.ndarray, src_rate: int, dst_rate: int) -> np.ndarray:
    if src_rate == dst_rate or len(samples) == 0:
        return samples
    duration = len(samples) / float(src_rate)
    out_len = max(1, int(round(duration * dst_rate)))
    x_old = np.linspace(0.0, 1.0, len(samples), endpoint=False)
    x_new = np.linspace(0.0, 1.0, out_len, endpoint=False)
    return np.interp(x_new, x_old, samples).astype(np.float32)


def handle_request(req: dict) -> dict:
    cmd = str(req.get("cmd", "")).strip().lower()
    if cmd == "ping":
        return {"ok": True, "stt": WHISPER_MODEL, "tts": "kokoro-v1.0"}

    if cmd == "warmup":
        get_stt()
        get_tts()
        return {"ok": True, "warmed": True}

    if cmd == "stt":
        b64 = req.get("pcm16_b64", "")
        src_rate = int(req.get("sample_rate", 16000) or 16000)
        if not b64:
            return {"ok": True, "text": ""}
        pcm_bytes = base64.b64decode(b64)
        audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        audio = resample_linear(audio, src_rate, 16000)
        if len(audio) < 1600:
            return {"ok": True, "text": ""}
        model = get_stt()
        segments, _ = model.transcribe(
            audio,
            beam_size=1,
            language="en",
            vad_filter=True,
        )
        text = " ".join(s.text.strip() for s in segments if s.text and s.text.strip()).strip()
        return {"ok": True, "text": text}

    if cmd == "stt_file_b64":
        b64 = req.get("audio_b64", "")
        ext = str(req.get("ext", ".webm") or ".webm")
        if not ext.startswith("."):
            ext = "." + ext
        if not b64:
            return {"ok": True, "text": ""}
        raw = base64.b64decode(b64)
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tf:
                tf.write(raw)
                tmp_path = tf.name
            model = get_stt()
            segments, _ = model.transcribe(
                tmp_path,
                beam_size=1,
                language="en",
                vad_filter=True,
            )
            text = " ".join(s.text.strip() for s in segments if s.text and s.text.strip()).strip()
            return {"ok": True, "text": text}
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    if cmd == "tts":
        text = str(req.get("text", "")).strip()
        voice = str(req.get("voice", "af_bella") or "af_bella")
        speed = float(req.get("speed", 1.05) or 1.05)
        if not text:
            return {"ok": True, "pcm16_b64": "", "sample_rate": 24000}
        kokoro = get_tts()
        samples, sample_rate = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
        arr = np.asarray(samples, dtype=np.float32)
        pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16)
        b64 = base64.b64encode(pcm16.tobytes()).decode("ascii")
        return {"ok": True, "pcm16_b64": b64, "sample_rate": int(sample_rate)}

    return {"ok": False, "error": f"Unknown command: {cmd}"}


def main():
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            resp = handle_request(req)
        except Exception as exc:
            resp = {"ok": False, "error": str(exc)}
        if req_id is not None:
            resp["id"] = req_id
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
