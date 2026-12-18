import base64
from collections import deque
import gc
import json
import os
import re
import sys
import threading
import time
import uuid

os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import torch

# Disable torch.compile/dynamo BEFORE importing transformers/stepaudio2 so
# stepaudio2.cosyvoice2 UpsampleConformerEncoderV2.forward_chunk runs at ~0.45s/chunk
# instead of stalling 10-12s per chunk in eager dynamo tracing.
torch._dynamo.config.disable = True

import librosa
import numpy as np
from transformers import AutoModel, AutoTokenizer

MODEL_DIR = os.environ.get(
    "LG_MINICPM_MODEL_DIR",
    r"E:\Github\Models\MiniCPM-o-4_5-GPTQ",
)

SPECIAL_TOKEN_RE = re.compile(
    r"<\|(?:tts_eos|tts_bos|tts_pad|im_end|im_start|endoftext|listen|speak|chunk_eos|chunk_tts_eos|turn_eos)\|>"
    r"|</?think>"
)

_model = None
_tokenizer = None
_session_id = uuid.uuid4().hex
_has_pending_user_audio = False

_gpu_lock = threading.Lock()
_stdout_lock = threading.Lock()
_interrupt_event = threading.Event()

_queue_cond = threading.Condition()
_work_queue: deque = deque()
_shutdown_requested = False


def emit(obj: dict) -> None:
    line = json.dumps(obj, ensure_ascii=False)
    with _stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def log_err(msg: str) -> None:
    sys.stderr.write(f"{msg}\n")
    sys.stderr.flush()


try:
    import triton
    import triton.language as tl

    @triton.jit
    def _int4_gemv_kernel(
        a_ptr,
        qw_ptr,
        sc_ptr,
        qz_ptr,
        out_ptr,
        N,
        K,
        group_size,
        stride_qwk,
        stride_qwn,
        stride_sc,
        stride_qz,
        BLOCK_N: tl.constexpr,
        BLOCK_K: tl.constexpr,
    ):
        pid_n = tl.program_id(0)
        offs_n = pid_n * BLOCK_N + tl.arange(0, BLOCK_N)
        mask_n = offs_n < N
        zeros_shift = (offs_n % 8) * 4
        qz_col = offs_n // 8

        acc = tl.zeros((BLOCK_N,), dtype=tl.float32)
        for k0 in range(0, K, BLOCK_K):
            offs_k = k0 + tl.arange(0, BLOCK_K)
            a = tl.load(a_ptr + offs_k).to(tl.float32)
            g = k0 // group_size
            sc = tl.load(sc_ptr + g * stride_sc + offs_n, mask=mask_n, other=0.0).to(tl.float32)
            qz = tl.load(qz_ptr + g * stride_qz + qz_col, mask=mask_n, other=0)
            z = (((qz >> zeros_shift) & 0xF) + 1).to(tl.float32)

            qw_row = offs_k // 8
            qw_shift = (offs_k % 8) * 4
            qw = tl.load(
                qw_ptr + qw_row[:, None] * stride_qwk + offs_n[None, :] * stride_qwn,
                mask=mask_n[None, :],
                other=0,
            )
            w = (((qw >> qw_shift[:, None]) & 0xF).to(tl.float32) - z[None, :]) * sc[None, :]
            acc += tl.sum(a[:, None] * w, axis=0)

        tl.store(out_ptr + offs_n, acc.to(out_ptr.dtype.element_ty), mask=mask_n)

    _HAS_TRITON_GEMV = True
except Exception:
    triton = None
    tl = None
    _int4_gemv_kernel = None
    _HAS_TRITON_GEMV = False


def _install_triton_and_optimum_patches() -> bool:
    """Enable fast single-config Triton GPTQ INT4 kernels + M=1 GEMV on Windows + MiniCPMO layer discovery."""
    triton_ready = False
    _DtypeSafeTritonQuantLinear = None

    try:
        if not _HAS_TRITON_GEMV:
            raise RuntimeError("triton import unavailable")
        from auto_gptq.nn_modules.qlinear.qlinear_triton import QuantLinear as _TritonQuantLinear
        from auto_gptq.nn_modules.triton_utils import kernels as _tk

        # Pin to 1 optimal config with num_stages=2 so CustomizedTritonAutoTuner skips
        # 40-rep autotune stalls and avoids Triton 3.2 num_stages=4 pipeliner bug on Windows.
        if getattr(_tk, "quant_matmul_248_kernel", None) is not None:
            _tk.quant_matmul_248_kernel.configs = [
                triton.Config(
                    {"BLOCK_SIZE_M": 64, "BLOCK_SIZE_N": 128, "BLOCK_SIZE_K": 32, "GROUP_SIZE_M": 8},
                    num_stages=2,
                    num_warps=4,
                )
            ]
        if getattr(_tk, "transpose_quant_matmul_248_kernel", None) is not None:
            _tk.transpose_quant_matmul_248_kernel.configs = [
                triton.Config(
                    {"BLOCK_SIZE_M": 64, "BLOCK_SIZE_N": 32, "BLOCK_SIZE_K": 128, "GROUP_SIZE_M": 8},
                    num_stages=2,
                    num_warps=4,
                )
            ]

        class DtypeSafeTritonQuantLinear(_TritonQuantLinear):
            def forward(self, x):
                orig_dtype = x.dtype
                out_shape = x.shape[:-1] + (self.outfeatures,)
                x_2d = x.reshape(-1, x.shape[-1])
                if x_2d.shape[0] == 1 and self.bits == 4 and (self.infeatures % 128 == 0):
                    out = torch.empty((1, self.outfeatures), device=x.device, dtype=orig_dtype)
                    grid = ((self.outfeatures + 63) // 64,)
                    _int4_gemv_kernel[grid](
                        x_2d.contiguous().view(-1),
                        self.qweight,
                        self.scales,
                        self.qzeros,
                        out.view(-1),
                        self.outfeatures,
                        self.infeatures,
                        self.group_size,
                        self.qweight.stride(0),
                        self.qweight.stride(1),
                        self.scales.stride(0),
                        self.qzeros.stride(0),
                        BLOCK_N=64,
                        BLOCK_K=128,
                        num_warps=4,
                        num_stages=2,
                    )
                    out = out.reshape(out_shape)
                    if self.bias is not None:
                        out = out + self.bias
                    return out

                x_half = x_2d.half() if orig_dtype != torch.float16 else x_2d
                out = _tk.quant_matmul_248(
                    x_half,
                    self.qweight,
                    self.scales,
                    self.qzeros,
                    self.g_idx,
                    self.bits,
                    self.maxq,
                )
                out = out.reshape(out_shape)
                if out.dtype != orig_dtype:
                    out = out.to(orig_dtype)
                if self.bias is not None:
                    out = out + self.bias
                return out

        _DtypeSafeTritonQuantLinear = DtypeSafeTritonQuantLinear
        triton_ready = True
    except Exception as exc:
        log_err(f"[triton-patch] Triton GPTQ unavailable ({exc}); using default auto_gptq")

    try:
        import optimum.gptq.quantizer as _ogq

        if not getattr(_ogq, "_lg_block_patched", False):
            _orig_get_block = _ogq.get_block_name_with_pattern

            def _patched_get_block(model):
                try:
                    return _orig_get_block(model)
                except ValueError:
                    if hasattr(model, "llm") and hasattr(model.llm, "model") and hasattr(model.llm.model, "layers"):
                        return "llm.model.layers"
                    raise

            _ogq.get_block_name_with_pattern = _patched_get_block
            _ogq._lg_block_patched = True

        if triton_ready and _DtypeSafeTritonQuantLinear is not None:
            _orig_select = _ogq.GPTQQuantizer.select_quant_linear

            def _patched_select_quant_linear(self, device_map=None, pack=False):
                _orig_select(self, device_map=device_map, pack=pack)
                if not _ogq.is_gptqmodel_available() and getattr(self, "bits", 4) in (2, 4, 8):
                    self.quant_linear = _DtypeSafeTritonQuantLinear

            _ogq.GPTQQuantizer.select_quant_linear = _patched_select_quant_linear
    except Exception as exc:
        log_err(f"[optimum-patch] Patch error: {exc}")

    return triton_ready


def resolve_ref_wav(gender: str) -> str:
    g = (gender or "female").strip().lower()
    if g == "male":
        candidates = [
            os.path.join(MODEL_DIR, "assets", "audio_cases", "elon_musk__system_ref_audio.wav"),
            os.path.join(MODEL_DIR, "assets", "HT_ref_audio.wav"),
            os.path.join(MODEL_DIR, "assets", "audio_cases", "minicpm_assistant__system_ref_audio.wav"),
        ]
    else:
        candidates = [
            os.path.join(MODEL_DIR, "assets", "audio_cases", "hermione__system_ref_audio.wav"),
            os.path.join(MODEL_DIR, "assets", "audio_cases", "hermione__000_assistant_audio.wav"),
            os.path.join(MODEL_DIR, "assets", "HT_ref_audio.wav"),
            os.path.join(MODEL_DIR, "assets", "audio_cases", "minicpm_assistant__system_ref_audio.wav"),
        ]
    for c in candidates:
        if os.path.exists(c):
            return c
    return ""


def ensure_loaded():
    global _model, _tokenizer
    if _model is not None:
        return _model

    if not os.path.exists(MODEL_DIR):
        raise RuntimeError(f"MiniCPM-o 4.5 model directory not found: {MODEL_DIR}")

    t_load_start = time.perf_counter()
    triton_ready = _install_triton_and_optimum_patches()

    _tokenizer = AutoTokenizer.from_pretrained(MODEL_DIR, trust_remote_code=True)
    device_map = {"": "cuda:0"} if torch.cuda.is_available() else "cpu"

    _model = AutoModel.from_pretrained(
        MODEL_DIR,
        trust_remote_code=True,
        attn_implementation="sdpa",
        torch_dtype=torch.bfloat16,
        device_map=device_map,
        init_vision=False,
        init_audio=True,
        init_tts=True,
    )
    _model.eval()
    # Pre-cast GPTQ scales & biases once so prefill/decode never re-allocates casts per layer.
    for mod in _model.modules():
        if hasattr(mod, "qweight") and hasattr(mod, "scales"):
            if getattr(mod.scales, "dtype", None) != torch.float16:
                mod.scales = mod.scales.half().contiguous()
            if getattr(mod, "bias", None) is not None and mod.bias.dtype != torch.bfloat16:
                mod.bias = mod.bias.to(torch.bfloat16).contiguous()

    _model.init_tts(enable_float16=False, n_timesteps=8)

    quant_cls = "unknown"
    try:
        q_proj = _model.llm.model.layers[0].self_attn.q_proj
        quant_cls = f"{q_proj.__class__.__module__}.{q_proj.__class__.__name__}"
    except Exception:
        pass
    load_ms = round((time.perf_counter() - t_load_start) * 1000.0, 1)
    log_err(f"[MiniCPM] loaded in {load_ms}ms triton={triton_ready} quant_linear={quant_cls}")
    return _model


def _clean_text(text: str) -> str:
    if not text:
        return ""
    cleaned = SPECIAL_TOKEN_RE.sub("", text)
    return cleaned


def emit_audio_chunks(waveform, text: str) -> bool:
    if waveform is None:
        return False
    if isinstance(waveform, torch.Tensor):
        arr = waveform.detach().cpu().float().numpy().reshape(-1)
    else:
        arr = np.asarray(waveform, dtype=np.float32).reshape(-1)

    if arr.size < 64:
        return False
    if float(np.max(np.abs(arr))) < 1e-4 and not (text or "").strip():
        return False

    pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16)
    raw_bytes = pcm16.tobytes()
    max_chunk = 48000
    sent_first = False
    for offset in range(0, len(raw_bytes), max_chunk):
        chunk = raw_bytes[offset : min(len(raw_bytes), offset + max_chunk)]
        b64 = base64.b64encode(chunk).decode("ascii")
        emit(
            {
                "event": "audio",
                "pcm16_b64": b64,
                "sample_rate": 24000,
                "text": text if not sent_first else "",
            }
        )
        sent_first = True
    return True


def _stream_reply(model) -> bool:
    t_start = time.perf_counter()
    spoke = False
    chunks_emitted = 0
    total_text_chars = 0
    interrupted = False

    model._streaming_generated_token_ids = []
    gen = model.streaming_generate(
        session_id=_session_id,
        generate_audio=True,
        audio_token_chunk_size=25,
        max_new_tokens=160,
        enable_thinking=False,
        use_tts_template=True,
        do_sample=True,
        temperature=0.7,
        top_p=0.85,
        repetition_penalty=1.05,
    )
    try:
        for wav_chunk, text_chunk in gen:
            if _interrupt_event.is_set():
                interrupted = True
                break
            clean = _clean_text(str(text_chunk or ""))
            if clean:
                total_text_chars += len(clean)
            if emit_audio_chunks(wav_chunk, clean):
                spoke = True
                chunks_emitted += 1
            elif clean.strip():
                emit({"event": "text", "text": clean})
                spoke = True
            if _interrupt_event.is_set():
                interrupted = True
                break
    finally:
        try:
            gen.close()
        except Exception:
            pass

    if spoke:
        emit({"event": "turn_complete"})

    reply_ms = round((time.perf_counter() - t_start) * 1000.0, 1)
    log_err(
        f"[MiniCPM] reply_ms={reply_ms} chunks={chunks_emitted} text_len={total_text_chars} interrupted={interrupted}"
    )
    return spoke


def _unload_locked() -> None:
    global _model, _tokenizer, _has_pending_user_audio
    _has_pending_user_audio = False
    _model = None
    _tokenizer = None
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def handle_gpu_request(req: dict) -> dict:
    global _session_id, _has_pending_user_audio
    cmd = str(req.get("cmd", "")).strip().lower()

    if cmd == "warmup":
        with _gpu_lock:
            ensure_loaded()
        return {"ok": True, "model": "MiniCPM-o-4.5"}

    if cmd == "prepare":
        sys_prompt = str(req.get("system_prompt") or "You are a helpful AI engineering assistant.").strip()
        gender = str(req.get("gender") or "female").strip().lower()
        ref_wav = str(req.get("ref_wav_path") or "").strip() or resolve_ref_wav(gender)
        ref_audio = None
        if ref_wav and os.path.exists(ref_wav):
            ref_audio, _ = librosa.load(ref_wav, sr=16000, mono=True)
            ref_audio = np.asarray(ref_audio, dtype=np.float32)

        with _gpu_lock:
            model = ensure_loaded()
            t_prep = time.perf_counter()
            _interrupt_event.clear()
            _has_pending_user_audio = False
            _session_id = uuid.uuid4().hex
            model.reset_session(reset_token2wav_cache=True)
            if ref_audio is not None:
                model.init_token2wav_cache(ref_audio)
                sys_msg = {
                    "role": "system",
                    "content": [
                        "Clone the voice in the provided audio prompt.",
                        ref_audio,
                        f"As an assistant, you will speak using this voice style.\n{sys_prompt}",
                    ],
                }
            else:
                sys_msg = {"role": "system", "content": [sys_prompt]}

            model.streaming_prefill(
                session_id=_session_id,
                msgs=[sys_msg],
                omni_mode=True,
                use_tts_template=True,
                enable_thinking=False,
            )
            prepare_ms = round((time.perf_counter() - t_prep) * 1000.0, 1)
            log_err(f"[MiniCPM] prepare_ms={prepare_ms} ref_audio={ref_audio is not None}")
        return {"ok": True, "ref_wav": ref_wav}

    if cmd == "audio_chunk":
        b64 = req.get("pcm16_b64", "")
        is_last_chunk = bool(req.get("is_last_chunk", False))
        if not b64:
            if is_last_chunk:
                with _gpu_lock:
                    model = ensure_loaded()
                    if _has_pending_user_audio:
                        _has_pending_user_audio = False
                        _interrupt_event.clear()
                        spoke = _stream_reply(model)
                        return {"ok": True, "spoke": spoke}
            return {"ok": True, "spoke": False}

        pcm_bytes = base64.b64decode(b64)
        audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        if audio.size < 800:
            return {"ok": True, "spoke": False}

        with _gpu_lock:
            model = ensure_loaded()
            _interrupt_event.clear()
            model.streaming_prefill(
                session_id=_session_id,
                msgs=[{"role": "user", "content": [audio]}],
                omni_mode=True,
                use_tts_template=True,
                enable_thinking=False,
                is_last_chunk=is_last_chunk,
            )
            _has_pending_user_audio = not is_last_chunk
            spoke = _stream_reply(model) if is_last_chunk else False
        return {"ok": True, "spoke": spoke}

    if cmd == "end_turn":
        with _gpu_lock:
            model = ensure_loaded()
            if not _has_pending_user_audio:
                return {"ok": True, "spoke": False}
            _has_pending_user_audio = False
            _interrupt_event.clear()
            spoke = _stream_reply(model)
        return {"ok": True, "spoke": spoke}

    if cmd == "text_turn":
        text = str(req.get("text") or "").strip()
        if not text:
            return {"ok": True, "spoke": False}
        with _gpu_lock:
            model = ensure_loaded()
            _interrupt_event.clear()
            _has_pending_user_audio = False
            model.streaming_prefill(
                session_id=_session_id,
                msgs=[{"role": "user", "content": [text]}],
                omni_mode=True,
                use_tts_template=True,
                enable_thinking=False,
            )
            spoke = _stream_reply(model)
        return {"ok": True, "spoke": spoke}

    if cmd == "unload":
        with _gpu_lock:
            _unload_locked()
        return {"ok": True}

    return {"ok": False, "error": f"Unknown command: {cmd}"}


def _gpu_worker_loop() -> None:
    while True:
        with _queue_cond:
            while not _work_queue and not _shutdown_requested:
                _queue_cond.wait()
            if _shutdown_requested and not _work_queue:
                break
            req = _work_queue.popleft()

        req_id = req.get("id")
        try:
            resp = handle_gpu_request(req)
        except Exception as exc:
            log_err(f"[MiniCPM] worker error on cmd={req.get('cmd')}: {exc}")
            resp = {"ok": False, "error": str(exc)}
        if req_id is not None:
            resp["id"] = req_id
        emit(resp)


def _drop_queued_turn_items_locked(include_all_audio: bool = False) -> None:
    if not _work_queue:
        return
    audio_indices = [
        idx for idx, item in enumerate(_work_queue)
        if str(item.get("cmd", "")).strip().lower() in ("audio_chunk", "end_turn")
    ]
    if include_all_audio:
        drop_set = set(audio_indices)
    else:
        # Keep at most 4 newest audio/end_turn items for a single utterance
        drop_set = set(audio_indices[:-4]) if len(audio_indices) > 4 else set()

    if not drop_set:
        return

    kept = deque()
    for idx, item in enumerate(_work_queue):
        if idx in drop_set:
            dropped_id = item.get("id")
            if dropped_id is not None:
                emit({"id": dropped_id, "ok": True, "spoke": False, "dropped": True})
        else:
            kept.append(item)
    _work_queue.clear()
    _work_queue.extend(kept)


def main() -> None:
    global _shutdown_requested
    worker_thread = threading.Thread(target=_gpu_worker_loop, name="minicpm-gpu-worker", daemon=True)
    worker_thread.start()

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:
                emit({"ok": False, "error": f"Invalid JSON: {exc}"})
                continue

            req_id = req.get("id")
            cmd = str(req.get("cmd", "")).strip().lower()

            if cmd == "ping":
                resp = {"ok": True, "model": "MiniCPM-o-4.5", "loaded": _model is not None}
                if req_id is not None:
                    resp["id"] = req_id
                emit(resp)
                continue

            if cmd == "interrupt":
                _interrupt_event.set()
                with _queue_cond:
                    _drop_queued_turn_items_locked(include_all_audio=True)
                resp = {"ok": True}
                if req_id is not None:
                    resp["id"] = req_id
                emit(resp)
                continue

            with _queue_cond:
                if cmd == "audio_chunk":
                    _drop_queued_turn_items_locked(include_all_audio=False)
                _work_queue.append(req)
                _queue_cond.notify()
    finally:
        _interrupt_event.set()
        with _queue_cond:
            _shutdown_requested = True
            _drop_queued_turn_items_locked(include_all_audio=True)
            _queue_cond.notify_all()
        worker_thread.join(timeout=5.0)
        with _gpu_lock:
            _unload_locked()


if __name__ == "__main__":
    main()
