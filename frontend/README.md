# KaggleLM Frontend (React + Vite + TypeScript)

Dark, minimal LM Studio / Antigravity-inspired developer interface wired to the local `.NET` backend at `http://localhost:5000`.

## Features

- **Always-Visible Deploy & Status Control Bar**
  - Model presets for Kaggle T4 ×2 (`qwen2.5-coder:14b`, `qwen2.5-coder:32b`, `deepseek-r1:14b`, `deepseek-r1:32b`) + custom model input
  - Auto-idle timeout selector (`15` / `30` / `60` min)
  - **Deploy to Kaggle** and **Stop Server** buttons
  - Live status pill polling `GET /api/status` every 5s with smooth 1-second **Session Timer** (vs. `12:00:00` max) and **Idle Countdown**
- **Chat Workspace**
  - Real-time SSE streaming from `POST http://localhost:5000/v1/chat/completions`
  - GFM Markdown rendering, Prism syntax-highlighted code blocks with one-click **Copy**
  - Collapsible `<think>...</think>` reasoning blocks for DeepSeek-R1 models
  - Collapsible right inspector panel: **System Prompt**, **Temperature** slider, and **IDE Connection Card** (VS Code Continue, Visual Studio, cURL)
- **Settings Panel**
  - Reads/saves `backend/config.json` via `GET /api/config` and `POST /api/config`
  - Masked secret inputs for Kaggle API Key, ngrok Auth Token, and Bearer API Key (with **Generate Key** button)
- **Toast Notifications**
  - Surfaces backend errors (missing Kaggle CLI, invalid token, quota limits, unreachable backend, offline tunnel)

## Secrets Note

**Never store secrets in this folder or in `.env` files with `VITE_` prefixes.** All `VITE_*` variables are bundled into browser JavaScript. Only the non-secret backend URL is configurable:

```env
# Optional (.env.local)
VITE_API_BASE_URL=http://localhost:5000
```

All credentials (Kaggle key, ngrok token, Bearer key) are entered in **Settings** and persisted only in `backend/config.json`.

## Scripts (Windows PowerShell)

> If PowerShell execution policy blocks `npm.ps1`, use `npm.cmd`.

```powershell
cd c:\Users\gaura\Documents\KaggleLm\frontend

# Install dependencies
npm.cmd install

# Start Vite dev server at http://localhost:5173
npm.cmd run dev

# Typecheck & production build
npm.cmd run build

# Preview production build
npm.cmd run preview
```

> Make sure the `.NET` backend is running on `http://localhost:5000` (its CORS policy allows `http://localhost:5173`).
