"""
KaggleLM Remote Video Worker Template (Wan 2.2 TI2V-5B via diffusers)
Runs inside a private Kaggle background GPU script.

The local .NET backend injects configuration values by replacing the
__KAGGLELM_*__ placeholders below before running `kaggle kernels push`.
"""

from __future__ import annotations

import gc
import hmac
import logging
import os
import queue
import signal
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

# ---------------------------------------------------------------------------
# Disk-safe Hugging Face cache BEFORE importing diffusers / transformers
# Keeps multi-GB weights out of /kaggle/working/ (20 GB quota).
# ---------------------------------------------------------------------------
HF_CACHE_DIR = "/kaggle/tmp/hf_cache"
OUTPUT_DIR = Path("/kaggle/tmp/outputs")
os.makedirs(HF_CACHE_DIR, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
os.environ["HF_HOME"] = HF_CACHE_DIR
os.environ["TRANSFORMERS_CACHE"] = os.path.join(HF_CACHE_DIR, "hub")
os.environ["HUGGINGFACE_HUB_CACHE"] = os.path.join(HF_CACHE_DIR, "hub")

# ---------------------------------------------------------------------------
# Injected configuration (replaced by KaggleLM .NET backend on deploy)
# ---------------------------------------------------------------------------
MODEL_ID: str = os.environ.get("KAGGLELM_MODEL_NAME", "__KAGGLELM_MODEL_NAME__")
NGROK_AUTH_TOKEN: str = os.environ.get("KAGGLELM_NGROK_TOKEN", "__KAGGLELM_NGROK_TOKEN__")
NGROK_STATIC_DOMAIN: str = os.environ.get("KAGGLELM_NGROK_DOMAIN", "__KAGGLELM_NGROK_DOMAIN__")
API_KEY: str = os.environ.get("KAGGLELM_API_KEY", "__KAGGLELM_API_KEY__")
_RAW_IDLE_TIMEOUT: str = os.environ.get(
    "KAGGLELM_IDLE_TIMEOUT_MINUTES", "__KAGGLELM_IDLE_TIMEOUT_MINUTES__"
)
IDLE_TIMEOUT_MINUTES: int = (
    int(_RAW_IDLE_TIMEOUT) if _RAW_IDLE_TIMEOUT.strip().lstrip("-").isdigit() else 30
)

DEFAULT_MODEL_ID = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"
WORKER_PORT: int = 8000
WATCHDOG_POLL_SECONDS: int = 15
SHUTDOWN_GRACE_SECONDS: float = 0.5

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    stream=sys.stdout,
)
logger = logging.getLogger("kagglelm.video")


def _is_unreplaced(value: str) -> bool:
    return value.startswith("__KAGGLELM_") and value.endswith("__")


def _effective_model_id() -> str:
    if not MODEL_ID or _is_unreplaced(MODEL_ID):
        return DEFAULT_MODEL_ID
    return MODEL_ID.strip()


def _validate_config() -> None:
    missing = []
    if not NGROK_AUTH_TOKEN or _is_unreplaced(NGROK_AUTH_TOKEN):
        missing.append("NGROK_AUTH_TOKEN")
    if not API_KEY or _is_unreplaced(API_KEY):
        missing.append("API_KEY")
    if missing:
        raise RuntimeError(f"Missing required video worker config: {', '.join(missing)}")


def _ensure_bootstrap_web_deps() -> None:
    """Install lightweight web/tunnel dependencies first so /health comes up fast."""
    required = {
        "fastapi": "fastapi>=0.115.0",
        "uvicorn": "uvicorn[standard]>=0.32.0",
        "pyngrok": "pyngrok>=7.2.0",
        "pydantic": "pydantic>=2.7.0",
    }
    missing = []
    for mod, spec in required.items():
        try:
            __import__(mod)
        except ImportError:
            missing.append(spec)
    if missing:
        logger.info("Installing web dependencies: %s", ", ".join(missing))
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", *missing], check=True)


def _ensure_video_ml_deps() -> None:
    """Install video diffusion dependencies without clobbering Kaggle's CUDA torch."""
    packages = [
        "diffusers>=0.33.0",
        "transformers>=4.49.0",
        "accelerate>=1.3.0",
        "ftfy",
        "imageio",
        "imageio-ffmpeg",
    ]
    try:
        import torch  # noqa: F401
    except ImportError:
        packages.insert(0, "torch")

    logger.info("Installing/updating video ML dependencies: %s", ", ".join(packages))
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "-q", "--upgrade", *packages],
        check=True,
    )

    # WanPipeline lives in recent diffusers releases; fall back to git main if absent.
    try:
        from diffusers import WanPipeline  # noqa: F401
    except ImportError:
        logger.info("WanPipeline not in wheel release; installing diffusers from git main...")
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "-q",
                "git+https://github.com/huggingface/diffusers.git",
            ],
            check=True,
        )


_ensure_bootstrap_web_deps()

from fastapi import FastAPI, HTTPException, Request, status  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402
from pyngrok import conf as ngrok_conf  # noqa: E402
from pyngrok import ngrok  # noqa: E402
import uvicorn  # noqa: E402


# ---------------------------------------------------------------------------
# Runtime state
# ---------------------------------------------------------------------------
START_TIME: float = time.monotonic()
_activity_lock = threading.Lock()
_last_activity_ts: float = START_TIME
_shutdown_lock = threading.Lock()
_shutting_down: bool = False

_model_ready: bool = False
_bootstrap_error: Optional[str] = None
_pipe = None
_ngrok_tunnel = None

_jobs_lock = threading.Lock()
_jobs: dict[str, "VideoJob"] = {}
_job_queue: "queue.Queue[str]" = queue.Queue()
_active_job_id: Optional[str] = None
_last_job_finished_ts: float = 0.0
POST_RENDER_GRACE_SECONDS: float = 120.0


@dataclass
class VideoJob:
    job_id: str
    prompt: str
    negative_prompt: str
    width: int
    height: int
    num_frames: int
    num_inference_steps: int
    guidance_scale: float
    seed: Optional[int]
    status: str = "queued"  # queued | generating | done | error
    progress: float = 0.0
    created_at: float = field(default_factory=time.monotonic)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    output_path: Optional[str] = None
    error: Optional[str] = None

    def elapsed_seconds(self) -> float:
        base = self.started_at or self.created_at
        end = self.finished_at or time.monotonic()
        return round(max(0.0, end - base), 1)


class GenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=2000)
    negativePrompt: str = Field(default="")
    width: int = Field(default=832, ge=256, le=1280)
    height: int = Field(default=480, ge=256, le=1280)
    numFrames: int = Field(default=49, ge=9, le=121)
    numInferenceSteps: int = Field(default=30, ge=5, le=80)
    guidanceScale: float = Field(default=5.0, ge=1.0, le=15.0)
    seed: Optional[int] = Field(default=None)


def _touch_activity() -> None:
    global _last_activity_ts
    with _activity_lock:
        _last_activity_ts = time.monotonic()


def _get_idle_seconds_remaining() -> int:
    if IDLE_TIMEOUT_MINUTES <= 0:
        return -1
    timeout_seconds = IDLE_TIMEOUT_MINUTES * 60
    with _activity_lock:
        elapsed = time.monotonic() - _last_activity_ts
    return max(0, int(timeout_seconds - elapsed))


def _verify_bearer(request: Request) -> None:
    auth_header = request.headers.get("authorization", "")
    scheme, _, token = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not hmac.compare_digest(token.strip(), API_KEY):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid API key.",
            headers={"WWW-Authenticate": "Bearer"},
        )


def _close_ngrok() -> None:
    global _ngrok_tunnel
    tunnel = _ngrok_tunnel
    _ngrok_tunnel = None
    try:
        if tunnel is not None:
            ngrok.disconnect(tunnel.public_url)
        ngrok.kill()
    except Exception as exc:
        logger.warning("Error closing ngrok tunnel: %s", exc)


def _perform_shutdown(reason: str) -> None:
    global _shutting_down
    with _shutdown_lock:
        if _shutting_down:
            return
        _shutting_down = True

    logger.info("Shutting down video worker: %s", reason)
    _close_ngrok()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)


def _watchdog_loop() -> None:
    if IDLE_TIMEOUT_MINUTES <= 0:
        logger.info("Idle watchdog disabled.")
        return

    timeout_seconds = IDLE_TIMEOUT_MINUTES * 60
    logger.info("Idle watchdog started: %d min (%ds).", IDLE_TIMEOUT_MINUTES, timeout_seconds)
    while not _shutting_down:
        time.sleep(WATCHDOG_POLL_SECONDS)
        if not _model_ready:
            continue
        # Never shut down while a video job is queued, rendering, encoding,
        # or within the post-render grace window while the client downloads the MP4.
        with _jobs_lock:
            busy = _active_job_id is not None or not _job_queue.empty()
            finished_ts = _last_job_finished_ts
        if busy or (finished_ts > 0.0 and (time.monotonic() - finished_ts) < POST_RENDER_GRACE_SECONDS):
            _touch_activity()
            continue

        with _activity_lock:
            elapsed = time.monotonic() - _last_activity_ts
        if elapsed >= timeout_seconds:
            _perform_shutdown(f"idle timeout reached ({int(elapsed)}s >= {timeout_seconds}s)")


def _open_ngrok_tunnel() -> str:
    global _ngrok_tunnel
    ngrok_conf.get_default().auth_token = NGROK_AUTH_TOKEN

    static_domain = (
        "" if _is_unreplaced(NGROK_STATIC_DOMAIN) else NGROK_STATIC_DOMAIN.strip()
    )
    if static_domain:
        cleaned = (
            static_domain.removeprefix("https://")
            .removeprefix("http://")
            .rstrip("/")
        )
        logger.info("Opening ngrok tunnel on static domain: %s", cleaned)
        try:
            # ngrok agent v3+ (config.Endpoint) expects `url` instead of `domain`.
            _ngrok_tunnel = ngrok.connect(addr=WORKER_PORT, url=f"https://{cleaned}")
        except Exception as exc:
            err_text = str(exc).lower()
            if "field url not found" in err_text or "unknown field" in err_text:
                logger.info("Retrying ngrok connect using legacy v2 `domain` option...")
                _ngrok_tunnel = ngrok.connect(
                    addr=WORKER_PORT, proto="http", domain=cleaned
                )
            else:
                raise
    else:
        logger.info("Opening ephemeral ngrok tunnel...")
        _ngrok_tunnel = ngrok.connect(addr=WORKER_PORT, proto="http")

    public_url = _ngrok_tunnel.public_url
    if public_url.startswith("http://"):
        public_url = "https://" + public_url[len("http://") :]
    return public_url


def _align_to_multiple(value: int, multiple: int) -> int:
    return max(multiple, (value // multiple) * multiple)


def _align_frames_for_wan(num_frames: int) -> int:
    # Wan 2.2 expects frame counts of the form 4k + 1 (e.g. 17, 33, 49, 81).
    k = max(2, round((num_frames - 1) / 4))
    return 4 * k + 1


def _log_memory(label: str) -> None:
    """Log CPU RAM and per-GPU VRAM usage to help diagnose OOMs in Kaggle logs."""
    try:
        ram_info = ""
        if os.path.exists("/proc/meminfo"):
            vals: dict[str, int] = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as fh:
                for line in fh:
                    parts = line.split()
                    if len(parts) >= 2 and parts[0] in ("MemTotal:", "MemAvailable:"):
                        vals[parts[0]] = int(parts[1]) // 1024  # MB
            if "MemTotal:" in vals and "MemAvailable:" in vals:
                used = vals["MemTotal:"] - vals["MemAvailable:"]
                ram_info = f"RAM {used}/{vals['MemTotal:']} MB (avail {vals['MemAvailable:']} MB)"

        gpu_parts = []
        if "torch" in sys.modules:
            import torch

            if torch.cuda.is_available():
                for idx in range(torch.cuda.device_count()):
                    alloc = torch.cuda.memory_allocated(idx) // (1024 * 1024)
                    resv = torch.cuda.memory_reserved(idx) // (1024 * 1024)
                    gpu_parts.append(f"GPU{idx} {alloc}MB alloc / {resv}MB resv")

        summary = " | ".join(p for p in [ram_info, *gpu_parts] if p)
        if summary:
            logger.info("[MEM %s] %s", label, summary)
    except Exception:
        pass


def _enable_safe_vae_memory(vae) -> None:
    if vae is None:
        return
    if hasattr(vae, "enable_slicing"):
        try:
            vae.enable_slicing()
        except Exception as exc:
            logger.warning("vae.enable_slicing() skipped: %s", exc)
    if hasattr(vae, "enable_tiling"):
        try:
            vae.enable_tiling(
                tile_sample_min_height=256,
                tile_sample_min_width=256,
                tile_sample_stride_height=64,
                tile_sample_stride_width=64,
            )
        except TypeError:
            vae.enable_tiling()
        except Exception as exc:
            logger.warning("vae.enable_tiling() skipped: %s", exc)


_dual_gpu_mode: bool = False


def _load_pipeline() -> None:
    global _pipe, _model_ready, _bootstrap_error, _dual_gpu_mode
    model_id = _effective_model_id()

    try:
        _ensure_video_ml_deps()
        import torch
        from diffusers import DiffusionPipeline

        num_gpus = torch.cuda.device_count() if torch.cuda.is_available() else 0
        if num_gpus > 0:
            major, minor = torch.cuda.get_device_capability(0)
            dtype = torch.bfloat16 if major >= 8 else torch.float16
            device_name = torch.cuda.get_device_name(0)
            logger.info(
                "Detected %d GPU(s): %s (CC %d.%d) -> using %s",
                num_gpus, device_name, major, minor, dtype,
            )
        else:
            dtype = torch.float32
            logger.warning("CUDA not detected! Running on CPU (will be extremely slow).")

        logger.info("Loading Wan 2.2 pipeline '%s' (cache=%s)...", model_id, HF_CACHE_DIR)
        load_kwargs = {"dtype": dtype, "low_cpu_mem_usage": True}
        try:
            from diffusers import WanPipeline

            try:
                pipe = WanPipeline.from_pretrained(model_id, **load_kwargs)
            except TypeError:
                pipe = WanPipeline.from_pretrained(
                    model_id, torch_dtype=dtype, low_cpu_mem_usage=True
                )
        except Exception as wan_exc:
            logger.warning(
                "WanPipeline load failed (%s); falling back to DiffusionPipeline...", wan_exc
            )
            try:
                pipe = DiffusionPipeline.from_pretrained(model_id, **load_kwargs)
            except TypeError:
                pipe = DiffusionPipeline.from_pretrained(
                    model_id, torch_dtype=dtype, low_cpu_mem_usage=True
                )

        _enable_safe_vae_memory(getattr(pipe, "vae", None))

        # Dual-T4 (Kaggle T4 x2) optimization:
        # Pin the ~11 GB UMT5 text encoder on cuda:1 so it NEVER sits in CPU RAM,
        # preventing Linux OOM ("Killed") during VAE decode at ~95%.
        if num_gpus >= 2 and getattr(pipe, "text_encoder", None) is not None:
            logger.info("Enabling Dual-T4 mode: pinning text_encoder to cuda:1.")
            pipe.text_encoder.to("cuda:1")
            _dual_gpu_mode = True
        else:
            logger.info("Enabling single-GPU model CPU offload.")
            pipe.enable_model_cpu_offload()
            _dual_gpu_mode = False

        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        _log_memory("loaded")

        _pipe = pipe
        _model_ready = True
        _touch_activity()
        logger.info("Video pipeline '%s' is ONLINE and ready.", model_id)
    except Exception as exc:
        _bootstrap_error = str(exc)
        logger.exception("Fatal error loading video pipeline: %s", exc)


def _decode_wan_latents_to_uint8(pipe, latents, torch_mod) -> "np.ndarray":
    import numpy as np

    vae = pipe.vae
    vae_dtype = next(vae.parameters()).dtype
    lat = latents.to(device="cuda:0", dtype=vae_dtype)

    if hasattr(vae.config, "latents_mean") and hasattr(vae.config, "latents_std"):
        z_dim = getattr(vae.config, "z_dim", lat.shape[1])
        latents_mean = (
            torch_mod.tensor(vae.config.latents_mean)
            .view(1, z_dim, 1, 1, 1)
            .to(lat.device, lat.dtype)
        )
        latents_std = (
            1.0
            / torch_mod.tensor(vae.config.latents_std)
            .view(1, z_dim, 1, 1, 1)
            .to(lat.device, lat.dtype)
        )
        lat = lat / latents_std + latents_mean

    video = vae.decode(lat, return_dict=False)[0]
    del lat

    # Expected Wan output: (B, C, F, H, W) in [-1, 1] -> convert directly to uint8 to save 4x RAM.
    if video.ndim == 5 and video.shape[1] == 3:
        frames_t = video[0].permute(1, 2, 3, 0).detach().float().clamp(-1.0, 1.0)
        frames_np = ((frames_t + 1.0) * 127.5).round().to(torch_mod.uint8).cpu().numpy()
        del video, frames_t
        return frames_np

    processed = pipe.video_processor.postprocess_video(video, output_type="np")[0]
    del video
    if processed.dtype != np.uint8:
        processed = np.clip(processed * 255.0, 0, 255).astype(np.uint8)
    return processed


def _write_mp4_streaming(frames_uint8, output_path: Path, fps: int = 16) -> None:
    import imageio

    with imageio.get_writer(str(output_path), fps=fps, codec="libx264", quality=7) as writer:
        for frame in frames_uint8:
            writer.append_data(frame)


def _render_job(job: VideoJob) -> None:
    import torch

    global _active_job_id, _last_job_finished_ts
    with _jobs_lock:
        _active_job_id = job.job_id
        job.status = "generating"
        job.started_at = time.monotonic()
        job.progress = 0.02

    _touch_activity()
    try:
        if _pipe is None:
            raise RuntimeError("Video pipeline is not loaded.")

        width = _align_to_multiple(job.width, 16)
        height = _align_to_multiple(job.height, 16)
        num_frames = _align_frames_for_wan(job.num_frames)
        steps = job.num_inference_steps

        generator = None
        if job.seed is not None:
            gen_device = "cuda:0" if torch.cuda.is_available() else "cpu"
            generator = torch.Generator(device=gen_device).manual_seed(job.seed)

        def on_step_end(_pipe_ref, step_index: int, _timestep, callback_kwargs):
            _touch_activity()
            pct = min(0.95, round((step_index + 1) / max(1, steps), 3))
            with _jobs_lock:
                job.progress = pct
            return callback_kwargs

        logger.info(
            "Rendering job %s (%dx%d, %d frames, %d steps, cfg=%.1f, seed=%s, dual_gpu=%s)...",
            job.job_id, width, height, num_frames, steps,
            job.guidance_scale, job.seed, _dual_gpu_mode,
        )
        _log_memory("pre-render")

        output_path = OUTPUT_DIR / f"{job.job_id}.mp4"
        frames_uint8 = None

        with torch.inference_mode():
            if _dual_gpu_mode:
                # Phase 1: Encode prompt on cuda:1 (keeps ~11 GB UMT5 out of CPU RAM!)
                prompt_embeds, negative_prompt_embeds = _pipe.encode_prompt(
                    prompt=job.prompt,
                    negative_prompt=job.negative_prompt or None,
                    do_classifier_free_guidance=job.guidance_scale > 1.0,
                    num_videos_per_prompt=1,
                    device=torch.device("cuda:1"),
                )
                prompt_embeds = prompt_embeds.to("cuda:0")
                if negative_prompt_embeds is not None:
                    negative_prompt_embeds = negative_prompt_embeds.to("cuda:0")
                _touch_activity()

                # Phase 2: Denoise latents with transformer on cuda:0
                if getattr(_pipe, "transformer", None) is not None:
                    _pipe.transformer.to("cuda:0")
                if getattr(_pipe, "transformer_2", None) is not None:
                    _pipe.transformer_2.to("cuda:0")

                call_kwargs = {
                    "prompt_embeds": prompt_embeds,
                    "negative_prompt_embeds": negative_prompt_embeds,
                    "width": width,
                    "height": height,
                    "num_frames": num_frames,
                    "num_inference_steps": steps,
                    "guidance_scale": job.guidance_scale,
                    "generator": generator,
                    "output_type": "latent",
                    "callback_on_step_end": on_step_end,
                }
                try:
                    result = _pipe(**call_kwargs)
                except TypeError:
                    call_kwargs.pop("callback_on_step_end", None)
                    result = _pipe(**call_kwargs)

                latents = result.frames.detach().to("cpu")
                del result, prompt_embeds, negative_prompt_embeds

                # Phase 3: Offload transformer to CPU BEFORE VAE decode so cuda:0 has full 15 GB!
                _touch_activity()
                with _jobs_lock:
                    job.progress = 0.96
                if getattr(_pipe, "transformer", None) is not None:
                    _pipe.transformer.to("cpu")
                if getattr(_pipe, "transformer_2", None) is not None:
                    _pipe.transformer_2.to("cpu")
                gc.collect()
                torch.cuda.empty_cache()
                _log_memory("pre-vae-decode")

                _pipe.vae.to("cuda:0")
                frames_uint8 = _decode_wan_latents_to_uint8(_pipe, latents, torch)
                del latents
                _pipe.vae.to("cpu")
                gc.collect()
                torch.cuda.empty_cache()
                _log_memory("post-vae-decode")
            else:
                call_kwargs = {
                    "prompt": job.prompt,
                    "negative_prompt": job.negative_prompt or None,
                    "width": width,
                    "height": height,
                    "num_frames": num_frames,
                    "num_inference_steps": steps,
                    "guidance_scale": job.guidance_scale,
                    "generator": generator,
                    "output_type": "np",
                    "callback_on_step_end": on_step_end,
                }
                try:
                    result = _pipe(**call_kwargs)
                except TypeError:
                    call_kwargs.pop("callback_on_step_end", None)
                    result = _pipe(**call_kwargs)

                import numpy as np

                raw_frames = result.frames[0]
                del result
                if raw_frames.dtype != np.uint8:
                    frames_uint8 = np.clip(raw_frames * 255.0, 0, 255).astype(np.uint8)
                else:
                    frames_uint8 = raw_frames
                del raw_frames
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

        _touch_activity()
        with _jobs_lock:
            job.progress = 0.98

        _write_mp4_streaming(frames_uint8, output_path, fps=16)
        del frames_uint8
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        _log_memory("post-encode")

        if not output_path.exists() or output_path.stat().st_size == 0:
            raise RuntimeError("MP4 encoding finished but output file is missing or empty.")

        _touch_activity()
        with _jobs_lock:
            job.output_path = str(output_path)
            job.progress = 1.0
            job.status = "done"
            job.finished_at = time.monotonic()

        logger.info("Job %s complete in %.1fs -> %s", job.job_id, job.elapsed_seconds(), output_path)
    except Exception as exc:
        logger.exception("Job %s failed: %s", job.job_id, exc)
        with _jobs_lock:
            job.status = "error"
            job.error = str(exc)
            job.finished_at = time.monotonic()
    finally:
        with _jobs_lock:
            _last_job_finished_ts = time.monotonic()
            _active_job_id = None
        _touch_activity()


def _job_worker_loop() -> None:
    while not _shutting_down:
        try:
            job_id = _job_queue.get(timeout=1.0)
        except queue.Empty:
            continue

        with _jobs_lock:
            job = _jobs.get(job_id)
        if job is None:
            continue

        _render_job(job)


# ---------------------------------------------------------------------------
# FastAPI server
# ---------------------------------------------------------------------------
app = FastAPI(title="KaggleLM Video Worker", version="1.0.0")


@app.get("/health")
async def health() -> JSONResponse:
    """Unauthenticated liveness probe. Deliberately does NOT reset idle timer."""
    uptime_seconds = max(0, int(time.monotonic() - START_TIME))
    if _bootstrap_error:
        state = "error"
    elif _model_ready:
        state = "online"
    else:
        state = "booting"

    with _jobs_lock:
        active_id = _active_job_id

    return JSONResponse(
        content={
            "status": state,
            "mode": "video",
            "model": _effective_model_id(),
            "uptime_seconds": uptime_seconds,
            "idle_seconds_remaining": _get_idle_seconds_remaining(),
            "active_job_id": active_id,
            "error": _bootstrap_error,
        }
    )


@app.post("/generate")
async def generate(payload: GenerateRequest, request: Request) -> JSONResponse:
    _verify_bearer(request)

    if _bootstrap_error:
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"error": f"Video pipeline failed to load: {_bootstrap_error}"},
        )

    if not _model_ready:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"error": "Wan 2.2 model is still loading on Kaggle. Wait until status is Online."},
        )

    _touch_activity()
    job_id = uuid.uuid4().hex[:12]
    job = VideoJob(
        job_id=job_id,
        prompt=payload.prompt.strip(),
        negative_prompt=payload.negativePrompt.strip(),
        width=payload.width,
        height=payload.height,
        num_frames=payload.numFrames,
        num_inference_steps=payload.numInferenceSteps,
        guidance_scale=payload.guidanceScale,
        seed=payload.seed,
    )

    with _jobs_lock:
        _jobs[job_id] = job
    _job_queue.put(job_id)

    return JSONResponse(content={"jobId": job_id, "status": "queued"})


@app.get("/status/{job_id}")
async def job_status(job_id: str, request: Request) -> JSONResponse:
    _verify_bearer(request)
    _touch_activity()

    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")

        return JSONResponse(
            content={
                "jobId": job.job_id,
                "status": job.status,
                "progress": job.progress,
                "elapsedSeconds": job.elapsed_seconds(),
                "error": job.error,
            }
        )


@app.get("/download/{job_id}")
async def download_video(job_id: str, request: Request) -> FileResponse:
    _verify_bearer(request)
    _touch_activity()

    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")
        if job.status != "done" or not job.output_path:
            raise HTTPException(status_code=409, detail=f"Job '{job_id}' is not ready (status={job.status}).")
        output_path = job.output_path

    if not os.path.exists(output_path):
        raise HTTPException(status_code=404, detail="Generated MP4 file is missing on disk.")

    return FileResponse(
        path=output_path,
        media_type="video/mp4",
        filename=f"kagglelm-{job_id}.mp4",
    )


@app.post("/shutdown")
async def shutdown(request: Request) -> JSONResponse:
    _verify_bearer(request)

    def _delayed_exit() -> None:
        time.sleep(SHUTDOWN_GRACE_SECONDS)
        _perform_shutdown("authenticated POST /shutdown request")

    threading.Thread(target=_delayed_exit, daemon=True).start()
    return JSONResponse(
        content={
            "status": "shutting_down",
            "message": "Video worker shutting down and releasing Kaggle GPU.",
        }
    )


def _handle_signal(signum: int, _frame) -> None:
    _perform_shutdown(f"received signal {signum}")


def main() -> None:
    _validate_config()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    # Open ngrok BEFORE downloading multi-GB weights so errors fail fast
    # and /health reports "booting" immediately.
    public_url = _open_ngrok_tunnel()
    print(f"READY_URL={public_url}", flush=True)
    logger.info("KaggleLM video worker listening on %s (model=%s)", public_url, _effective_model_id())

    threading.Thread(target=_watchdog_loop, name="idle-watchdog", daemon=True).start()
    threading.Thread(target=_job_worker_loop, name="video-job-worker", daemon=True).start()
    threading.Thread(target=_load_pipeline, name="wan-loader", daemon=True).start()

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=WORKER_PORT,
        log_level="info",
        access_log=False,
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        logger.exception("Fatal video worker error: %s", exc)
        _close_ngrok()
        sys.exit(1)
