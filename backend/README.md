# KaggleLM Backend (.NET Minimal API)

Local controller and unbuffered OpenAI-compatible reverse proxy running on `http://localhost:5000` with CORS enabled for `http://localhost:5173`.

## Configuration & Secrets (`config.json`)

The backend stores all credentials and runtime state in **`backend/config.json`** (excluded from Git via the root `.gitignore`).

- **Auto-creation:** `backend/config.json` does **not** exist in a fresh clone. It is created automatically the first time you call `GET /api/config` or `POST /api/config` (generating a secure `klm_...` Bearer API key automatically).
- **Manual setup:** Copy [`config.example.json`](config.example.json) to `config.json` and fill in your values.
- **Secret masking:** `GET /api/config` never returns raw secrets (`kaggleApiKey`, `ngrokAuthToken`, `apiKey`). It returns masked previews (e.g., `supe...1234`) alongside boolean flags (`hasKaggleApiKey`, `hasNgrokAuthToken`, `hasApiKey`).
- **Safe partial updates:** Passing blank or omitted secret fields (or the masked placeholder) to `POST /api/config` preserves the existing stored secret.
- **No global file mutation:** Credentials are injected only into the `kaggle` CLI subprocess environment — `KGAT_...` tokens use `KAGGLE_API_TOKEN`, while legacy `kaggle.json` keys use `KAGGLE_USERNAME` + `KAGGLE_KEY`. Your `~/.kaggle/` files are never modified.

### Schema (`config.example.json`)

```json
{
  "kaggleUsername": "",
  "kaggleApiKey": "",
  "ngrokAuthToken": "",
  "ngrokStaticDomain": "",
  "apiKey": "",
  "defaultIdleTimeoutMinutes": 30,
  "kernelSlug": "kagglelm-worker",
  "activeModel": "",
  "activeTunnelUrl": "",
  "lastDeployedAtUtc": null
}
```

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | Service info and endpoint summary |
| `GET` | `/api/config` | Read config with secret keys masked |
| `POST` | `/api/config` | Update config (supports `regenerateApiKey: true`) |
| `POST` | `/api/deploy` | Accepts `{ modelName, idleTimeoutMinutes }`, writes `./deploy_bundle/`, runs `kaggle kernels push -p ./deploy_bundle` |
| `GET` | `/api/status` | Runs `kaggle kernels status` + probes `<tunnelUrl>/health` → returns `Offline`, `Queued`, `Booting`, `Online`, or `Error` |
| `POST` | `/api/stop` | Sends authenticated `POST /shutdown` to the active tunnel URL |
| `GET` | `/v1/models` | Reverse-proxied to remote worker with Bearer token |
| `POST` | `/v1/chat/completions` | Unbuffered reverse proxy supporting `text/event-stream` SSE streaming |

> Note: `./deploy_bundle/` contains the rendered `server_template.py` (with injected secrets) and `kernel-metadata.json` (`enable_gpu: true`, `enable_internet: true`, `is_private: true`). It is gitignored.

## Target Framework

`KaggleLM.Api.csproj` uses **zero external NuGet dependencies** and targets `net10.0` (matching the locally installed ASP.NET Core 10/11 SDKs). All code uses standard .NET 8/9+ Minimal APIs — change `<TargetFramework>` to `net8.0` or `net9.0` if those targeting packs are installed on your machine.

## Run & Verify (Windows PowerShell)

```powershell
cd c:\Users\gaura\Documents\KaggleLm\backend
dotnet run
```

In a second PowerShell window:

```powershell
# Verify config (creates backend/config.json automatically on first call)
Invoke-RestMethod http://localhost:5000/api/config

# Check status
Invoke-RestMethod http://localhost:5000/api/status

# Verify streaming once Online (use curl.exe so PowerShell does not buffer SSE)
curl.exe -N http://localhost:5000/v1/chat/completions `
  -H "Content-Type: application/json" `
  -d '{\"model\":\"qwen2.5-coder:14b\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"Say hi\"}]}'
```
