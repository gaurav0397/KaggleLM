"""
KaggleLM Serverless Video Worker — Modal (Wan 2.2 TI2V-5B)
Uses async `.spawn()` + polling via a CPU-only FastAPI app so long cold starts
and video renders NEVER hit Modal's 150-second HTTP request timeout.

Deploy:
  powershell -ExecutionPolicy Bypass -File modal/deploy-modal.ps1
"""

from __future__ import annotations

import gc
import hmac
import os
import tempfile
import time
from pathlib import Path
from typing import Optional

import modal

MODEL_ID = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"
HF_CACHE_DIR = "/models/hf_cache"

app = modal.App("kagglelm-wan22")

# Persistent volume so ~20+ GB model weights download only once across cold starts.
weights_volume = modal.Volume.from_name("wan22-weights", create_if_missing=True)

gpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git")
    .pip_install(
        "torch",
        "diffusers>=0.32.0",
        "transformers",
        "accelerate",
        "ftfy",
        "imageio",
        "imageio-ffmpeg",
    )
    .env(
        {
            "HF_HOME": HF_CACHE_DIR,
            "TRANSFORMERS_CACHE": f"{HF_CACHE_DIR}/hub",
            "HUGGINGFACE_HUB_CACHE": f"{HF_CACHE_DIR}/hub",
        }
    )
)

web_image = modal.Image.debian_slim(python_version="3.11").pip_install(
    "fastapi[standard]"
)


def _align_multiple(value: int, multiple: int) -> int:
    return max(multiple, (value // multiple) * multiple)


def _align_wan_frames(num_frames: int) -> int:
    # Wan 2.2 requires frame counts of the form 4k + 1 (e.g. 17, 33, 49, 81).
    k = max(2, round((num_frames - 1) / 4))
    return 4 * k + 1


def _verify_optional_key(provided_key: Optional[str]) -> bool:
    expected = os.environ.get("KAGGLELM_MODAL_API_KEY", "").strip()
    if not expected:
        return True
    if not provided_key:
        return False
    return hmac.compare_digest(provided_key.strip(), expected)


# Switch gpu="L4" (24 GB VRAM, fast) to gpu="T4" for lower hourly cost.
@app.cls(
    image=gpu_image,
    gpu="L4",
    volumes={"/models": weights_volume},
    timeout=900,
    scaledown_window=120,
)
class Wan22Generator:
    @modal.enter()
    def load_model(self) -> None:
        import torch
        from diffusers import DiffusionPipeline

        t0 = time.monotonic()
        os.makedirs(HF_CACHE_DIR, exist_ok=True)
        dtype = torch.float16

        print(f"[KaggleLM/Modal] Loading {MODEL_ID} with {dtype} (cache={HF_CACHE_DIR})...")
        try:
            from diffusers import WanPipeline

            try:
                pipe = WanPipeline.from_pretrained(
                    MODEL_ID, dtype=dtype, low_cpu_mem_usage=True
                )
            except TypeError:
                pipe = WanPipeline.from_pretrained(
                    MODEL_ID, torch_dtype=dtype, low_cpu_mem_usage=True
                )
        except Exception as exc:
            print(f"[KaggleLM/Modal] WanPipeline fallback to DiffusionPipeline: {exc}")
            try:
                pipe = DiffusionPipeline.from_pretrained(
                    MODEL_ID, dtype=dtype, low_cpu_mem_usage=True
                )
            except TypeError:
                pipe = DiffusionPipeline.from_pretrained(
                    MODEL_ID, torch_dtype=dtype, low_cpu_mem_usage=True
                )

        pipe.enable_model_cpu_offload()
        if hasattr(pipe, "vae") and pipe.vae is not None:
            if hasattr(pipe.vae, "enable_slicing"):
                pipe.vae.enable_slicing()
            if hasattr(pipe.vae, "enable_tiling"):
                try:
                    pipe.vae.enable_tiling(
                        tile_sample_min_height=256,
                        tile_sample_min_width=256,
                        tile_sample_stride_height=64,
                        tile_sample_stride_width=64,
                    )
                except TypeError:
                    pipe.vae.enable_tiling()

        # Persist downloaded Hugging Face weights into the Modal Volume.
        weights_volume.commit()
        self.pipe = pipe
        print(f"[KaggleLM/Modal] Wan 2.2 pipeline ready in {time.monotonic() - t0:.1f}s.")

    @modal.method()
    def render_job(self, params: dict) -> dict:
        import imageio
        import numpy as np
        import torch

        t0 = time.monotonic()
        prompt = str(params["prompt"]).strip()
        negative_prompt = str(params.get("negativePrompt", "") or "").strip()
        safe_w = _align_multiple(int(params.get("width", 832)), 16)
        safe_h = _align_multiple(int(params.get("height", 480)), 16)
        safe_frames = _align_wan_frames(int(params.get("numFrames", 49)))
        steps = int(params.get("numInferenceSteps", 30))
        guidance_scale = float(params.get("guidanceScale", 5.0))
        raw_seed = params.get("seed")
        seed = int(raw_seed) if raw_seed is not None and str(raw_seed).strip() != "" else None

        generator = None
        if seed is not None:
            device = "cuda" if torch.cuda.is_available() else "cpu"
            generator = torch.Generator(device=device).manual_seed(seed)

        print(
            f"[KaggleLM/Modal] Rendering {safe_w}x{safe_h}, {safe_frames}f, "
            f"{steps} steps, cfg={guidance_scale}, seed={seed}..."
        )

        with torch.inference_mode():
            result = self.pipe(
                prompt=prompt,
                negative_prompt=negative_prompt or None,
                width=safe_w,
                height=safe_h,
                num_frames=safe_frames,
                num_inference_steps=steps,
                guidance_scale=guidance_scale,
                generator=generator,
                output_type="np",
            )

        raw_frames = result.frames[0]
        del result

        if raw_frames.dtype != np.uint8:
            frames_uint8 = np.clip(raw_frames * 255.0, 0, 255).astype(np.uint8)
        else:
            frames_uint8 = raw_frames
        del raw_frames

        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
            tmp_path = Path(tmp.name)

        try:
            with imageio.get_writer(
                str(tmp_path), fps=16, codec="libx264", quality=7
            ) as writer:
                for frame in frames_uint8:
                    writer.append_data(frame)

            video_bytes = tmp_path.read_bytes()
            elapsed = round(time.monotonic() - t0, 1)
            print(f"[KaggleLM/Modal] Render complete in {elapsed}s ({len(video_bytes):,} bytes).")
            return {
                "video_bytes": video_bytes,
                "elapsed_seconds": elapsed,
            }
        finally:
            del frames_uint8
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()


# CPU-only FastAPI app:
# - Never bills GPU time for /health or /status polling
# - Returns jobId in <1s via .spawn() so Modal's 150s HTTP timeout can never trigger
@app.function(image=web_image, scaledown_window=60)
@modal.asgi_app()
def api():
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.responses import JSONResponse, Response

    web = FastAPI(title="KaggleLM Modal Wan 2.2 API")

    @web.get("/health")
    def health():
        return {
            "status": "online",
            "provider": "modal",
            "model": MODEL_ID,
        }

    @web.post("/generate")
    async def generate(request: Request):
        payload = await request.json()
        if not _verify_optional_key(payload.get("apiKey")):
            raise HTTPException(status_code=401, detail="Invalid API key.")

        prompt = str(payload.get("prompt", "")).strip()
        if not prompt:
            raise HTTPException(status_code=400, detail="`prompt` is required.")

        params = {
            "prompt": prompt,
            "negativePrompt": str(payload.get("negativePrompt", "") or "").strip(),
            "width": max(256, min(1280, int(payload.get("width", 832)))),
            "height": max(256, min(1280, int(payload.get("height", 480)))),
            "numFrames": max(9, min(121, int(payload.get("numFrames", 49)))),
            "numInferenceSteps": max(5, min(80, int(payload.get("numInferenceSteps", 30)))),
            "guidanceScale": max(1.0, min(15.0, float(payload.get("guidanceScale", 5.0)))),
            "seed": payload.get("seed"),
        }

        call = Wan22Generator().render_job.spawn(params)
        return JSONResponse(
            content={
                "jobId": call.object_id,
                "status": "generating",
            }
        )

    @web.get("/status/{job_id}")
    def job_status(job_id: str):
        try:
            call = modal.FunctionCall.from_id(job_id)
            result = call.get(timeout=0.0)
            return JSONResponse(
                content={
                    "jobId": job_id,
                    "status": "done",
                    "progress": 1.0,
                    "elapsedSeconds": result.get("elapsed_seconds", 0),
                    "error": None,
                }
            )
        except TimeoutError:
            return JSONResponse(
                content={
                    "jobId": job_id,
                    "status": "generating",
                    "progress": 0.5,
                    "elapsedSeconds": 0,
                    "error": None,
                }
            )
        except Exception as exc:
            return JSONResponse(
                content={
                    "jobId": job_id,
                    "status": "error",
                    "progress": 0,
                    "elapsedSeconds": 0,
                    "error": str(exc),
                }
            )

    @web.get("/download/{job_id}")
    def download(job_id: str):
        try:
            call = modal.FunctionCall.from_id(job_id)
            result = call.get(timeout=5.0)
        except TimeoutError as exc:
            raise HTTPException(status_code=409, detail="Video is still rendering.") from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Render failed: {exc}") from exc

        video_bytes = result["video_bytes"]
        return Response(
            content=video_bytes,
            media_type="video/mp4",
            headers={"Content-Disposition": f'inline; filename="kagglelm-{job_id}.mp4"'},
        )

    return web
