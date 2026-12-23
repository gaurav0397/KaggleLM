"""
KaggleLM Remote Worker Template
Runs inside a Kaggle background GPU script (T4 x2, ~30 GB VRAM, max 12h/session).

The local .NET backend injects configuration values by replacing the
__KAGGLELM_*__ placeholders below before running `kaggle kernels push`.
"""

from __future__ import annotations

import hmac
import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator, Optional

# ---------------------------------------------------------------------------
# Injected configuration (replaced by KaggleLM .NET backend on deploy)
# ---------------------------------------------------------------------------
MODEL_NAME: str = os.environ.get("KAGGLELM_MODEL_NAME", "__KAGGLELM_MODEL_NAME__")
NGROK_AUTH_TOKEN: str = os.environ.get("KAGGLELM_NGROK_TOKEN", "__KAGGLELM_NGROK_TOKEN__")
NGROK_STATIC_DOMAIN: str = os.environ.get("KAGGLELM_NGROK_DOMAIN", "__KAGGLELM_NGROK_DOMAIN__")
API_KEY: str = os.environ.get("KAGGLELM_API_KEY", "__KAGGLELM_API_KEY__")
_RAW_IDLE_TIMEOUT: str = os.environ.get("KAGGLELM_IDLE_TIMEOUT_MINUTES", "__KAGGLELM_IDLE_TIMEOUT_MINUTES__")
IDLE_TIMEOUT_MINUTES: int = int(_RAW_IDLE_TIMEOUT) if _RAW_IDLE_TIMEOUT.strip().lstrip("-").isdigit() else 30

OLLAMA_HOST: str = "127.0.0.1:11434"
OLLAMA_BASE_URL: str = f"http://{OLLAMA_HOST}"
WORKER_PORT: int = 8000
WATCHDOG_POLL_SECONDS: int = 15
SHUTDOWN_GRACE_SECONDS: float = 0.5

# Hop-by-hop headers excluded from reverse proxy forwarding (RFC 9110)
HOP_BY_HOP_HEADERS: frozenset[str] = frozenset(
    {
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "host",
        "content-length",
    }
)

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    stream=sys.stdout,
)
logger = logging.getLogger("kagglelm.worker")


def _ensure_python_deps() -> None:
    """Install required Python packages when running in a fresh Kaggle container."""
    required = {
        "fastapi": "fastapi>=0.115.0",
        "uvicorn": "uvicorn[standard]>=0.32.0",
        "httpx": "httpx>=0.27.0",
        "pyngrok": "pyngrok>=7.2.0",
    }
    missing = []
    for module_name, package_spec in required.items():
        try:
            __import__(module_name)
        except ImportError:
            missing.append(package_spec)

    if missing:
        logger.info("Installing missing Python packages: %s", ", ".join(missing))
        subprocess.run(
            [sys.executable, "-m", "pip", "install", "-q", *missing],
            check=True,
        )


def _is_unreplaced(value: str) -> bool:
    return value.startswith("__KAGGLELM_") and value.endswith("__")


def _validate_config() -> None:
    missing = []
    if not MODEL_NAME or _is_unreplaced(MODEL_NAME):
        missing.append("MODEL_NAME")
    if not NGROK_AUTH_TOKEN or _is_unreplaced(NGROK_AUTH_TOKEN):
        missing.append("NGROK_AUTH_TOKEN")
    if not API_KEY or _is_unreplaced(API_KEY):
        missing.append("API_KEY")
    if missing:
        raise RuntimeError(f"Missing required worker configuration: {', '.join(missing)}")


_ensure_python_deps()

import httpx  # noqa: E402
from fastapi import FastAPI, HTTPException, Request, status  # noqa: E402
from fastapi.responses import JSONResponse, Response, StreamingResponse  # noqa: E402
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
_ollama_process: Optional[subprocess.Popen[bytes]] = None
_ollama_log_file = None
_http_client: Optional[httpx.AsyncClient] = None
_ngrok_tunnel = None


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


def _install_ollama() -> None:
    if shutil.which("ollama") is not None:
        logger.info("Ollama binary already installed.")
        return

    # Recent Ollama releases extract archives using zstd on Linux.
    if shutil.which("zstd") is None and shutil.which("apt-get") is not None:
        logger.info("Installing zstd prerequisite for Ollama installer...")
        subprocess.run(
            ["apt-get", "update", "-qq"],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        subprocess.run(
            ["apt-get", "install", "-y", "-qq", "zstd"],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    logger.info("Installing Ollama...")
    subprocess.run(
        ["bash", "-c", "curl -fsSL https://ollama.com/install.sh | sh"],
        check=True,
    )
    logger.info("Ollama installed successfully.")


def _start_ollama() -> None:
    global _ollama_process, _ollama_log_file

    env = os.environ.copy()
    env["OLLAMA_HOST"] = OLLAMA_HOST
    env["OLLAMA_ORIGINS"] = "*"
    # Keep weights pinned in VRAM; the watchdog handles full container shutdown.
    env["OLLAMA_KEEP_ALIVE"] = "-1"
    # Raise default context window from 2k-4k so IDE prompts + tool schemas
    # (e.g. Visual Studio Copilot BYOM) are not silently truncated.
    env.setdefault("OLLAMA_CONTEXT_LENGTH", "16384")

    _ollama_log_file = open("/tmp/ollama.log", "wb")
    logger.info("Starting Ollama server on %s ...", OLLAMA_HOST)
    _ollama_process = subprocess.Popen(
        ["ollama", "serve"],
        env=env,
        stdout=_ollama_log_file,
        stderr=subprocess.STDOUT,
    )

    deadline = time.monotonic() + 90.0
    while time.monotonic() < deadline:
        if _ollama_process.poll() is not None:
            raise RuntimeError(
                f"Ollama exited unexpectedly with code {_ollama_process.returncode}. "
                "Check /tmp/ollama.log for details."
            )
        try:
            resp = httpx.get(f"{OLLAMA_BASE_URL}/api/tags", timeout=2.0)
            if resp.status_code == 200:
                logger.info("Ollama server is ready.")
                return
        except Exception:
            pass
        time.sleep(1.0)

    raise TimeoutError("Timed out waiting for Ollama server to become ready.")


def _pull_model(model_name: str) -> None:
    global _model_ready
    logger.info("Pulling model '%s' (this may take a few minutes)...", model_name)
    subprocess.run(["ollama", "pull", model_name], check=True)
    _model_ready = True
    _touch_activity()
    logger.info("Model '%s' is ready.", model_name)


def _stop_ollama() -> None:
    global _ollama_process, _ollama_log_file
    proc = _ollama_process
    _ollama_process = None
    if proc is not None and proc.poll() is None:
        logger.info("Stopping Ollama server (pid=%s)...", proc.pid)
        try:
            proc.terminate()
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        except Exception as exc:
            logger.warning("Error stopping Ollama: %s", exc)

    if _ollama_log_file is not None:
        try:
            _ollama_log_file.close()
        except Exception:
            pass
        _ollama_log_file = None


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
    """Stop Ollama and ngrok, then exit immediately so Kaggle releases the GPU."""
    global _shutting_down
    with _shutdown_lock:
        if _shutting_down:
            return
        _shutting_down = True

    logger.info("Shutting down worker: %s", reason)
    _close_ngrok()
    _stop_ollama()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)


def _watchdog_loop() -> None:
    if IDLE_TIMEOUT_MINUTES <= 0:
        logger.info("Idle watchdog disabled (IDLE_TIMEOUT_MINUTES=%d).", IDLE_TIMEOUT_MINUTES)
        return

    timeout_seconds = IDLE_TIMEOUT_MINUTES * 60
    logger.info(
        "Idle watchdog started: auto-shutdown after %d minutes (%ds) of inactivity.",
        IDLE_TIMEOUT_MINUTES,
        timeout_seconds,
    )
    while not _shutting_down:
        time.sleep(WATCHDOG_POLL_SECONDS)
        if not _model_ready:
            # Never shut down while the model is still downloading/booting.
            continue
        with _activity_lock:
            elapsed = time.monotonic() - _last_activity_ts
        if elapsed >= timeout_seconds:
            _perform_shutdown(
                f"idle timeout reached ({int(elapsed)}s >= {timeout_seconds}s)"
            )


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


def _filter_headers(headers: httpx.Headers | dict[str, str], strip_auth: bool = False) -> dict[str, str]:
    filtered: dict[str, str] = {}
    for key, value in headers.items():
        lower = key.lower()
        if lower in HOP_BY_HOP_HEADERS:
            continue
        if strip_auth and lower == "authorization":
            continue
        filtered[key] = value
    return filtered


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    global _http_client
    _http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=30.0, read=600.0, write=60.0, pool=30.0),
        follow_redirects=False,
    )
    try:
        yield
    finally:
        await _http_client.aclose()
        _http_client = None


app = FastAPI(title="KaggleLM Worker", version="1.0.0", lifespan=lifespan)


@app.get("/health")
async def health() -> JSONResponse:
    """Unauthenticated liveness probe. Deliberately does NOT reset idle timer."""
    uptime_seconds = max(0, int(time.monotonic() - START_TIME))
    return JSONResponse(
        content={
            "status": "online" if _model_ready else "booting",
            "model": MODEL_NAME,
            "uptime_seconds": uptime_seconds,
            "idle_seconds_remaining": _get_idle_seconds_remaining(),
        }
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
            "message": "Ollama stopping and Kaggle GPU container exiting.",
        }
    )


@app.api_route(
    "/v1/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
)
async def proxy_openai(path: str, request: Request) -> Response:
    _verify_bearer(request)

    if not _model_ready:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "error": {
                    "message": (
                        f"Model '{MODEL_NAME}' is still downloading/booting on Kaggle. "
                        "Wait until /health status reports 'online'."
                    ),
                    "type": "service_unavailable",
                    "code": "model_loading",
                }
            },
        )

    _touch_activity()

    if _http_client is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Proxy HTTP client is not initialized.",
        )

    target_url = f"{OLLAMA_BASE_URL}/v1/{path}"
    if request.url.query:
        target_url = f"{target_url}?{request.url.query}"

    body = await request.body()
    headers = _filter_headers(dict(request.headers), strip_auth=True)

    upstream_req = _http_client.build_request(
        method=request.method,
        url=target_url,
        headers=headers,
        content=body,
    )

    try:
        upstream_resp = await _http_client.send(upstream_req, stream=True)
    except httpx.RequestError as exc:
        logger.error("Failed to reach Ollama at %s: %s", target_url, exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to connect to Ollama backend: {exc}",
        ) from exc

    content_type = upstream_resp.headers.get("content-type", "")
    response_headers = _filter_headers(upstream_resp.headers)

    if "text/event-stream" in content_type.lower():
        response_headers["Cache-Control"] = "no-cache"
        response_headers["X-Accel-Buffering"] = "no"

        async def stream_body() -> AsyncIterator[bytes]:
            try:
                async for chunk in upstream_resp.aiter_raw():
                    if chunk:
                        yield chunk
            finally:
                _touch_activity()
                await upstream_resp.aclose()

        return StreamingResponse(
            stream_body(),
            status_code=upstream_resp.status_code,
            headers=response_headers,
            media_type="text/event-stream",
        )

    try:
        content = await upstream_resp.aread()
    finally:
        await upstream_resp.aclose()
        _touch_activity()

    return Response(
        content=content,
        status_code=upstream_resp.status_code,
        headers=response_headers,
        media_type=content_type or None,
    )


def _handle_signal(signum: int, _frame) -> None:
    _perform_shutdown(f"received signal {signum}")


def _bootstrap_ollama_and_model() -> None:
    try:
        _install_ollama()
        _start_ollama()
        _pull_model(MODEL_NAME)
    except Exception as exc:
        logger.exception("Fatal Ollama bootstrap error: %s", exc)
        _close_ngrok()
        _stop_ollama()
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(1)


def main() -> None:
    _validate_config()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    # Open ngrok BEFORE downloading multi-GB weights so token/domain errors fail fast
    # and /health immediately reports `status: "booting"` while the model pulls.
    public_url = _open_ngrok_tunnel()
    # Canonical ready marker parsed by the local controller / user logs.
    print(f"READY_URL={public_url}", flush=True)
    logger.info("KaggleLM worker listening on %s (model=%s)", public_url, MODEL_NAME)

    watchdog = threading.Thread(target=_watchdog_loop, name="idle-watchdog", daemon=True)
    watchdog.start()

    bootstrap = threading.Thread(
        target=_bootstrap_ollama_and_model,
        name="ollama-bootstrap",
        daemon=True,
    )
    bootstrap.start()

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
        logger.exception("Fatal worker error: %s", exc)
        _close_ngrok()
        _stop_ollama()
        sys.exit(1)
