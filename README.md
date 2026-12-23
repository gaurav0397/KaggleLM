# KaggleLM

Local-control, cloud-compute AI bridge that deploys open-weight LLMs to Kaggle's free **T4 ×2 GPU** (~30 GB combined VRAM, up to 12 hours per session) and exposes them as an OpenAI-compatible API at `http://localhost:5000/v1` for your local IDEs (**VS Code Continue**, **Visual Studio BYOM**) and built-in React chat studio.

## Architecture

```text
KaggleLm/
├── worker/      # Python template pushed to Kaggle (Ollama + FastAPI + pyngrok + idle watchdog)
├── backend/     # Local .NET Minimal API controller & unbuffered OpenAI SSE reverse proxy (:5000)
├── frontend/    # React + Vite + TypeScript + Tailwind dark developer UI (:5173)
└── .gitignore   # Ignores config.json, kaggle.json, deploy_bundle/, bin/, obj/, node_modules/
```

```text
VS Code / Visual Studio / React UI (:5173)
        │  OpenAI API (no key needed locally)
        ▼
Local .NET Backend (http://localhost:5000)
        │  Injects Bearer token + ngrok-skip-browser-warning
        ▼
ngrok HTTPS Tunnel  ──►  Kaggle T4 ×2 Container
                          ├── FastAPI wrapper (:8000, /v1/*, /health, /shutdown)
                          ├── Idle watchdog (auto-exits GPU container)
                          └── Ollama (:11434) serving your model
```

## Where to Put Secrets

**Do NOT put secrets in `appsettings.json`, `frontend/`, or any tracked file.**

All secrets live in a single local, gitignored file: **`backend/config.json`**.

| Secret | Where to get it |
| --- | --- |
| **Kaggle Username** & **API Token / Key** | Kaggle → Settings → API → *Generate New Token* (`KGAT_...` token) or legacy `kaggle.json` key |
| **ngrok Auth Token** | [dashboard.ngrok.com](https://dashboard.ngrok.com) → *Your Authtoken* |
| **ngrok Static Domain** *(optional)* | ngrok → *Cloud Edge → Domains* (free tier gives 1 static domain; avoids pasting ephemeral URLs) |
| **Bearer API Key** | Auto-generated (`klm_...`) on first run or via **Generate Key** in the Settings UI |

You have two ways to set them:

1. **Recommended — Settings UI:** Launch the backend and frontend, open `http://localhost:5173`, go to **Settings**, fill in your credentials, and click **Save Settings**. The backend creates and updates `backend/config.json` automatically.
2. **Manual — JSON file:** Copy [`backend/config.example.json`](backend/config.example.json) to `backend/config.json` and fill in your values (never commit `config.json`).

### Is `config.json` ignored by Git?

Yes. The root [`.gitignore`](.gitignore) explicitly excludes:
- `config.json` and `**/config.json`
- `kaggle.json` and `**/kaggle.json`
- `deploy_bundle/` and `**/deploy_bundle/` (generated on deploy; contains injected tokens)
- `bin/`, `obj/`, `node_modules/`, `.env`, `*.local.json`, and logs

> Note: `backend/config.json` is not committed in the repo — it is created automatically the first time you save settings or hit `GET /api/config`. If you also have a global `~/.kaggle/kaggle.json`, the backend leaves it untouched and passes `KAGGLE_USERNAME` / `KAGGLE_KEY` only to the `kaggle` CLI subprocess.

## Prerequisites

- **.NET SDK** (repo targets `net10.0` to match the installed SDK; change `<TargetFramework>` in `backend/KaggleLM.Api.csproj` to `net8.0` or `net9.0` if needed)
- **Node.js** (18+ / 20+ / 22+)
- **Python 3** + **Kaggle CLI**:
  ```powershell
  pip install kaggle
  ```
- A free **Kaggle** account (phone-verified for GPU & Internet access) and a free **ngrok** account

## Quick Start (Windows PowerShell)

**Terminal 1 — Start the `.NET` Backend (`http://localhost:5000`):**
```powershell
cd backend
dotnet run
```

**Terminal 2 — Start the React Frontend (`http://localhost:5173`):**
```powershell
cd frontend
# Use npm.cmd if PowerShell execution policy blocks npm.ps1
npm.cmd install
npm.cmd run dev
```

Open `http://localhost:5173`:
1. Go to **Settings**, enter your Kaggle username, Kaggle API key, ngrok auth token (and optional static domain), and click **Save Settings**.
2. In the top control bar, choose a preset (`qwen2.5-coder:14b`, `qwen2.5-coder:32b`, `deepseek-r1:14b`, `deepseek-r1:32b`, or custom) and idle timeout (`15` / `30` / `60` min).
3. Click **Deploy to Kaggle** and watch the status pill progress: `Offline` → `Queued` → `Booting` → `Online`.
4. If you did **not** set a static ngrok domain, check your Kaggle kernel logs for `READY_URL=https://...`, then paste it into **Settings → Active Tunnel URL** and save.
5. Start chatting in the app or point your IDE to `http://localhost:5000/v1`.
6. Click **Stop Server** when finished so Kaggle releases your GPU quota immediately.

## IDE Integration

- **Base URL:** `http://localhost:5000/v1`
- **API Key:** any placeholder (e.g. `local-proxy`) — the local backend automatically attaches your real Bearer key before forwarding to Kaggle.
- **Model ID:** the active model deployed on Kaggle (e.g. `qwen2.5-coder:14b`).

Ready-to-copy snippets for **VS Code (Continue)**, **Visual Studio**, and **cURL** are inside the right-hand inspector panel in the Chat Workspace.

## Sub-Project Docs

- [`backend/README.md`](backend/README.md) — API endpoints, configuration schema, secret masking, and PowerShell tests
- [`frontend/README.md`](frontend/README.md) — UI architecture, environment variables, and build scripts
- [`worker/README.md`](worker/README.md) — Remote Kaggle script lifecycle, watchdog, and manual testing
