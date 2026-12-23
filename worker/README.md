# KaggleLM Remote Worker (Python)

Runs inside a private **Kaggle background GPU script** (T4 ×2, ~30 GB combined VRAM, up to 12 hours per session with no browser idle timeout).

## Files

- `server_template.py` — Template injected with secrets and model config by the `.NET` backend during `POST /api/deploy`.
- `requirements.txt` — Reference list of Python dependencies (`fastapi`, `uvicorn[standard]`, `httpx`, `pyngrok`). `server_template.py` also installs any missing packages automatically inside a fresh Kaggle container.

## Lifecycle

1. Installs missing Python packages and **Ollama** (`zstd` checked for Linux extraction).
2. Starts `ollama serve` on `127.0.0.1:11434` (`OLLAMA_KEEP_ALIVE=-1`) and logs output to `/tmp/ollama.log`.
3. Pulls the injected `MODEL_NAME`.
4. Starts a daemon **idle watchdog** thread (checks every 15s; only begins counting down once the model finishes pulling).
5. Opens an **ngrok** HTTPS tunnel (using `NGROK_STATIC_DOMAIN` if provided, otherwise an ephemeral URL) and prints:
   ```text
   READY_URL=https://<public-ngrok-url>
   ```
6. Serves the FastAPI wrapper on port `8000`:
   - `GET /health` — Unauthenticated liveness probe returning `status`, `model`, `uptime_seconds`, and `idle_seconds_remaining`. Does **not** reset the idle timer.
   - `POST /shutdown` — Authenticated via Bearer token. Closes ngrok, stops Ollama, and calls `os._exit(0)` so Kaggle releases the GPU immediately.
   - `/v1/{path}` — Authenticated reverse proxy to `http://127.0.0.1:11434/v1/{path}` supporting both **SSE streaming** (`text/event-stream`) and non-streaming responses. Resets the idle timer.

## Do Not Edit Secrets Directly Here

Keep the `__KAGGLELM_*__` placeholders untouched in `worker/server_template.py`.

During deployment, the backend reads this template, safely escapes your values from `backend/config.json`, writes the rendered copy to `backend/deploy_bundle/server_template.py` (gitignored), and runs `kaggle kernels push -p backend/deploy_bundle`.

## Standalone Local Test (Optional)

You can run `server_template.py` directly on Linux/macOS with Ollama installed by passing environment variables instead of placeholder injection:

```bash
export KAGGLELM_MODEL_NAME="qwen2.5-coder:7b"
export KAGGLELM_NGROK_TOKEN="your-ngrok-token"
export KAGGLELM_NGROK_DOMAIN=""
export KAGGLELM_API_KEY="dev-secret-key"
export KAGGLELM_IDLE_TIMEOUT_MINUTES="30"
python3 worker/server_template.py
```

## Finding an Ephemeral Tunnel URL

If you leave **ngrok Static Domain** blank, open your pushed kernel (`kagglelm-worker`) on Kaggle and inspect its output log for the line:

```text
READY_URL=https://xxxx-xx-xx.ngrok-free.app
```

Paste that URL into **Settings → Active Tunnel URL** in the frontend (or send it via `POST /api/config` with `{"activeTunnelUrl": "https://..."}`).
