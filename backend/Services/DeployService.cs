using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

public sealed class DeployService
{
    public const string HealthClientName = "WorkerHealth";
    public const string DefaultVideoModelId = "Wan-AI/Wan2.2-TI2V-5B-Diffusers";

    private const string ModelPlaceholder = "__KAGGLELM_MODEL_NAME__";
    private const string NgrokTokenPlaceholder = "__KAGGLELM_NGROK_TOKEN__";
    private const string NgrokDomainPlaceholder = "__KAGGLELM_NGROK_DOMAIN__";
    private const string ApiKeyPlaceholder = "__KAGGLELM_API_KEY__";
    private const string IdleTimeoutPlaceholder = "__KAGGLELM_IDLE_TIMEOUT_MINUTES__";

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);

    private static readonly JsonSerializerOptions MetadataJsonOptions = new()
    {
        WriteIndented = true
    };

    private readonly IHostEnvironment _env;
    private readonly ConfigService _configService;
    private readonly KaggleProcessService _kaggleProcess;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<DeployService> _logger;

    public DeployService(
        IHostEnvironment env,
        ConfigService configService,
        KaggleProcessService kaggleProcess,
        IHttpClientFactory httpClientFactory,
        ILogger<DeployService> logger)
    {
        _env = env;
        _configService = configService;
        _kaggleProcess = kaggleProcess;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    public async Task<(bool Ok, int StatusCode, DeployResponse Payload)> DeployAsync(
        DeployRequest request,
        CancellationToken ct = default)
    {
        var config = await _configService.GetAsync(ct);
        var mode = ConfigService.NormalizeMode(request.Mode ?? config.ActiveMode);
        var isVideo = mode == "video";

        var modelName = request.ModelName?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(modelName))
        {
            if (isVideo)
            {
                modelName = DefaultVideoModelId;
            }
            else
            {
                return (false, StatusCodes.Status400BadRequest, new DeployResponse(
                    Success: false,
                    KernelId: string.Empty,
                    ModelName: string.Empty,
                    IdleTimeoutMinutes: 0,
                    BundlePath: string.Empty,
                    ExpectedTunnelUrl: null,
                    Message: "`modelName` is required (e.g. `qwen2.5-coder:14b`).",
                    CliOutput: null
                ));
            }
        }

        var missingFields = new List<string>();
        if (string.IsNullOrWhiteSpace(config.KaggleUsername)) missingFields.Add("kaggleUsername");
        if (string.IsNullOrWhiteSpace(config.KaggleApiKey)) missingFields.Add("kaggleApiKey");
        if (string.IsNullOrWhiteSpace(config.NgrokAuthToken)) missingFields.Add("ngrokAuthToken");

        if (missingFields.Count > 0)
        {
            return (false, StatusCodes.Status400BadRequest, new DeployResponse(
                Success: false,
                KernelId: string.Empty,
                ModelName: modelName,
                IdleTimeoutMinutes: config.DefaultIdleTimeoutMinutes,
                BundlePath: string.Empty,
                ExpectedTunnelUrl: null,
                Message: $"Missing required config fields: {string.Join(", ", missingFields)}. Save them via POST /api/config first.",
                CliOutput: null
            ));
        }

        // Kaggle free tier usually allows 1 active GPU session; cleanly shut down any
        // running worker of the opposite mode before pushing the new kernel.
        var existingTunnel = config.ResolveTunnelUrl();
        if (!string.IsNullOrWhiteSpace(existingTunnel))
        {
            var runningHealth = await ProbeHealthAsync(existingTunnel, ct);
            if (runningHealth is not null)
            {
                var runningMode = ConfigService.NormalizeMode(runningHealth.Mode);
                if (!string.Equals(runningMode, mode, StringComparison.OrdinalIgnoreCase))
                {
                    _logger.LogInformation(
                        "Switching mode {FromMode} -> {ToMode}; stopping active worker at {TunnelUrl}...",
                        runningMode, mode, existingTunnel);
                    await StopAsync(ct);
                    await Task.Delay(TimeSpan.FromSeconds(1), ct);
                }
            }
        }

        var idleTimeout = request.IdleTimeoutMinutes ?? config.DefaultIdleTimeoutMinutes;
        idleTimeout = Math.Clamp(idleTimeout, 0, 720);

        var templateFileName = isVideo ? "video_worker_template.py" : "server_template.py";
        var templatePath = ResolveWorkerTemplatePath(templateFileName);
        if (templatePath is null)
        {
            return (false, StatusCodes.Status500InternalServerError, new DeployResponse(
                Success: false,
                KernelId: string.Empty,
                ModelName: modelName,
                IdleTimeoutMinutes: idleTimeout,
                BundlePath: string.Empty,
                ExpectedTunnelUrl: null,
                Message: $"Could not locate worker/{templateFileName} relative to the backend directory.",
                CliOutput: null
            ));
        }

        var slug = isVideo ? config.VideoKernelSlug : config.KernelSlug;
        var kernelId = $"{config.KaggleUsername}/{slug}";
        var bundleFolderName = isVideo ? "deploy_bundle_video" : "deploy_bundle";
        var bundleDir = Path.Combine(_env.ContentRootPath, bundleFolderName);
        Directory.CreateDirectory(bundleDir);

        var templateContent = await File.ReadAllTextAsync(templatePath, Utf8NoBom, ct);
        string renderedScript;
        try
        {
            renderedScript = RenderWorkerScript(templateContent, modelName, config, idleTimeout, templateFileName);
        }
        catch (InvalidOperationException ex)
        {
            return (false, StatusCodes.Status500InternalServerError, new DeployResponse(
                Success: false,
                KernelId: kernelId,
                ModelName: modelName,
                IdleTimeoutMinutes: idleTimeout,
                BundlePath: bundleDir,
                ExpectedTunnelUrl: null,
                Message: ex.Message,
                CliOutput: null
            ));
        }

        var scriptPath = Path.Combine(bundleDir, templateFileName);
        await File.WriteAllTextAsync(scriptPath, renderedScript.Replace("\r\n", "\n"), Utf8NoBom, ct);

        var metadata = new Dictionary<string, object>
        {
            ["id"] = kernelId,
            ["title"] = isVideo ? "KaggleLM Video Worker" : "KaggleLM Worker",
            ["code_file"] = templateFileName,
            ["language"] = "python",
            ["kernel_type"] = "script",
            ["is_private"] = true,
            ["enable_gpu"] = true,
            ["enable_tpu"] = false,
            ["enable_internet"] = true,
            ["dataset_sources"] = Array.Empty<string>(),
            ["competition_sources"] = Array.Empty<string>(),
            ["kernel_sources"] = Array.Empty<string>(),
            ["model_sources"] = Array.Empty<string>()
        };

        var metadataPath = Path.Combine(bundleDir, "kernel-metadata.json");
        var metadataJson = JsonSerializer.Serialize(metadata, MetadataJsonOptions);
        await File.WriteAllTextAsync(metadataPath, metadataJson, Utf8NoBom, ct);

        _logger.LogInformation(
            "Pushing Kaggle {Mode} kernel {KernelId} for model {ModelName} (idle={Idle}m)...",
            mode, kernelId, modelName, idleTimeout);
        var result = await _kaggleProcess.PushKernelAsync(bundleDir, config, ct);

        var expectedTunnelUrl = string.IsNullOrWhiteSpace(config.NgrokStaticDomain)
            ? null
            : AppConfig.NormalizeBaseUrl(config.NgrokStaticDomain);

        if (!result.Started || result.ExitCode != 0)
        {
            return (false, StatusCodes.Status502BadGateway, new DeployResponse(
                Success: false,
                KernelId: kernelId,
                ModelName: modelName,
                IdleTimeoutMinutes: idleTimeout,
                BundlePath: bundleDir,
                ExpectedTunnelUrl: expectedTunnelUrl,
                Message: result.Started
                    ? "Kaggle kernel push failed. Check cliOutput for details."
                    : result.StdErr,
                CliOutput: result.CombinedOutput
            ));
        }

        await _configService.MutateAsync(c =>
        {
            c.ActiveMode = mode;
            c.ActiveModel = modelName;
            c.LastDeployedAtUtc = DateTimeOffset.UtcNow;
            // Only overwrite activeTunnelUrl when a static domain is known;
            // never wipe a previously saved URL unnecessarily during deploy.
            if (!string.IsNullOrWhiteSpace(expectedTunnelUrl))
            {
                c.ActiveTunnelUrl = expectedTunnelUrl;
            }
        }, ct);

        var message = expectedTunnelUrl is not null
            ? $"{(isVideo ? "Video" : "LLM")} kernel pushed to Kaggle. Worker will come online at {expectedTunnelUrl}."
            : $"{(isVideo ? "Video" : "LLM")} kernel pushed to Kaggle. Copy READY_URL from the Kaggle logs into Settings (activeTunnelUrl).";

        return (true, StatusCodes.Status200OK, new DeployResponse(
            Success: true,
            KernelId: kernelId,
            ModelName: modelName,
            IdleTimeoutMinutes: idleTimeout,
            BundlePath: bundleDir,
            ExpectedTunnelUrl: expectedTunnelUrl,
            Message: message,
            CliOutput: result.CombinedOutput
        ));
    }

    public async Task<StatusResponse> GetStatusAsync(CancellationToken ct = default)
    {
        var config = await _configService.GetAsync(ct);
        var activeMode = ConfigService.NormalizeMode(config.ActiveMode);
        var activeSlug = activeMode == "video" ? config.VideoKernelSlug : config.KernelSlug;
        var tunnelUrl = config.ResolveTunnelUrl();
        var hasCredentials =
            !string.IsNullOrWhiteSpace(config.KaggleUsername) &&
            !string.IsNullOrWhiteSpace(config.KaggleApiKey);
        var kernelId = string.IsNullOrWhiteSpace(config.KaggleUsername)
            ? null
            : $"{config.KaggleUsername}/{activeSlug}";

        Task<ProcessResult?> kaggleTask = hasCredentials && kernelId is not null
            ? FetchKaggleStatusSafeAsync(kernelId, config, ct)
            : Task.FromResult<ProcessResult?>(null);

        Task<WorkerHealthPayload?> healthTask = !string.IsNullOrWhiteSpace(tunnelUrl)
            ? ProbeHealthAsync(tunnelUrl, ct)
            : Task.FromResult<WorkerHealthPayload?>(null);

        await Task.WhenAll(kaggleTask, healthTask);

        var kaggleResult = await kaggleTask;
        var health = await healthTask;

        var rawKaggleOutput = kaggleResult?.CombinedOutput;
        var parsedKaggleStatus = ParseKaggleStatus(rawKaggleOutput);

        if (health is not null)
        {
            // Persist the confirmed healthy tunnel URL so it survives backend restarts
            // and never gets lost during subsequent transient poll failures.
            if (!string.IsNullOrWhiteSpace(tunnelUrl))
            {
                await _configService.SaveActiveTunnelUrlIfChangedAsync(tunnelUrl, ct);
            }

            var detectedMode = ConfigService.NormalizeMode(health.Mode ?? activeMode);
            var isError = string.Equals(health.Status, "error", StringComparison.OrdinalIgnoreCase);
            var isOnline = string.Equals(health.Status, "online", StringComparison.OrdinalIgnoreCase);
            var workerState = isError ? WorkerState.Error : isOnline ? WorkerState.Online : WorkerState.Booting;
            var statusMessage = isError
                ? $"Remote {detectedMode} worker error: {health.Error ?? "check Kaggle logs."}"
                : isOnline
                    ? detectedMode == "video"
                        ? "Wan 2.2 video worker is online and ready to generate."
                        : "Remote worker is online and ready for OpenAI-compatible requests."
                    : detectedMode == "video"
                        ? "Video worker container is reachable and installing/loading Wan 2.2."
                        : "Remote worker container is reachable and pulling/loading the model.";

            return new StatusResponse(
                State: workerState,
                KernelId: kernelId,
                KaggleStatus: parsedKaggleStatus ?? "running",
                TunnelUrl: tunnelUrl,
                Model: health.Model ?? (string.IsNullOrWhiteSpace(config.ActiveModel) ? null : config.ActiveModel),
                UptimeSeconds: health.UptimeSeconds,
                IdleSecondsRemaining: health.IdleSecondsRemaining,
                LastDeployedAtUtc: config.LastDeployedAtUtc,
                Message: statusMessage,
                RawKaggleOutput: rawKaggleOutput,
                Mode: detectedMode,
                ActiveJobId: health.ActiveJobId
            );
        }

        var state = MapStateFromKaggleStatus(parsedKaggleStatus, kaggleResult, hasCredentials);
        var message = state switch
        {
            WorkerState.Queued => "Kaggle kernel is queued waiting for a GPU worker.",
            WorkerState.Booting => string.IsNullOrWhiteSpace(tunnelUrl)
                ? "Kaggle kernel is running. Waiting for READY_URL (configure an ngrok static domain or set activeTunnelUrl)."
                : "Kaggle kernel is running; waiting for the ngrok tunnel /health endpoint to respond.",
            WorkerState.Error => string.IsNullOrWhiteSpace(rawKaggleOutput)
                ? "Failed to query Kaggle kernel status."
                : $"Kaggle reported an error: {rawKaggleOutput}",
            WorkerState.Offline when !hasCredentials && string.IsNullOrWhiteSpace(tunnelUrl) =>
                "Not configured yet. Save Kaggle credentials and ngrok token via POST /api/config.",
            _ => "Remote worker is offline."
        };

        return new StatusResponse(
            State: state,
            KernelId: kernelId,
            KaggleStatus: parsedKaggleStatus,
            TunnelUrl: string.IsNullOrWhiteSpace(tunnelUrl) ? null : tunnelUrl,
            Model: string.IsNullOrWhiteSpace(config.ActiveModel) ? null : config.ActiveModel,
            UptimeSeconds: null,
            IdleSecondsRemaining: null,
            LastDeployedAtUtc: config.LastDeployedAtUtc,
            Message: message,
            RawKaggleOutput: rawKaggleOutput,
            Mode: activeMode,
            ActiveJobId: null
        );
    }

    public async Task<(bool Ok, int StatusCode, StopResponse Payload)> StopAsync(CancellationToken ct = default)
    {
        var config = await _configService.GetAsync(ct);
        var tunnelUrl = config.ResolveTunnelUrl();

        if (string.IsNullOrWhiteSpace(tunnelUrl))
        {
            return (false, StatusCodes.Status400BadRequest, new StopResponse(
                Success: false,
                TunnelUrl: null,
                Message: "No active tunnel URL configured. Set ngrokStaticDomain or activeTunnelUrl first."
            ));
        }

        var client = _httpClientFactory.CreateClient(HealthClientName);
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{tunnelUrl}/shutdown");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", config.ApiKey);
        req.Headers.TryAddWithoutValidation("ngrok-skip-browser-warning", "true");

        try
        {
            using var resp = await client.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
            {
                var body = await resp.Content.ReadAsStringAsync(ct);
                var isNgrokOffline =
                    resp.StatusCode == System.Net.HttpStatusCode.NotFound &&
                    (body.Contains("ERR_NGROK_3200", StringComparison.OrdinalIgnoreCase) ||
                     body.Contains("is offline", StringComparison.OrdinalIgnoreCase));

                if (isNgrokOffline)
                {
                    return (false, StatusCodes.Status404NotFound, new StopResponse(
                        Success: false,
                        TunnelUrl: tunnelUrl,
                        Message: "Worker is already offline (ngrok tunnel is not connected)."
                    ));
                }

                return (false, (int)resp.StatusCode, new StopResponse(
                    Success: false,
                    TunnelUrl: tunnelUrl,
                    Message: $"Worker rejected shutdown (HTTP {(int)resp.StatusCode}): {body}"
                ));
            }

            if (string.IsNullOrWhiteSpace(config.NgrokStaticDomain))
            {
                await _configService.MutateAsync(c => c.ActiveTunnelUrl = string.Empty, ct);
            }

            return (true, StatusCodes.Status200OK, new StopResponse(
                Success: true,
                TunnelUrl: tunnelUrl,
                Message: "Authenticated shutdown command sent. Ollama is stopping and the Kaggle GPU container will exit."
            ));
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Could not reach worker tunnel at {TunnelUrl} during /shutdown.", tunnelUrl);
            return (false, StatusCodes.Status502BadGateway, new StopResponse(
                Success: false,
                TunnelUrl: tunnelUrl,
                Message: $"Could not reach active worker at {tunnelUrl}: {ex.Message}"
            ));
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (false, StatusCodes.Status504GatewayTimeout, new StopResponse(
                Success: false,
                TunnelUrl: tunnelUrl,
                Message: $"Timed out waiting for shutdown acknowledgement from {tunnelUrl}."
            ));
        }
    }

    private async Task<ProcessResult?> FetchKaggleStatusSafeAsync(
        string kernelId,
        AppConfig config,
        CancellationToken ct)
    {
        try
        {
            return await _kaggleProcess.GetKernelStatusAsync(kernelId, config, ct);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Error running kaggle kernels status for {KernelId}.", kernelId);
            return null;
        }
    }

    private async Task<WorkerHealthPayload?> ProbeHealthAsync(string tunnelUrl, CancellationToken ct)
    {
        try
        {
            var client = _httpClientFactory.CreateClient(HealthClientName);
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{tunnelUrl}/health");
            req.Headers.TryAddWithoutValidation("ngrok-skip-browser-warning", "true");

            using var resp = await client.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
            {
                return null;
            }

            await using var stream = await resp.Content.ReadAsStreamAsync(ct);
            return await JsonSerializer.DeserializeAsync<WorkerHealthPayload>(stream, cancellationToken: ct);
        }
        catch
        {
            return null;
        }
    }

    private static WorkerState MapStateFromKaggleStatus(
        string? kaggleStatus,
        ProcessResult? kaggleResult,
        bool hasCredentials)
    {
        if (!string.IsNullOrEmpty(kaggleStatus))
        {
            var normalized = kaggleStatus.ToLowerInvariant();
            if (normalized.Contains("queued")) return WorkerState.Queued;
            if (normalized.Contains("running")) return WorkerState.Booting;
            if (normalized.Contains("error") || normalized.Contains("failed")) return WorkerState.Error;
            if (normalized.Contains("complete") || normalized.Contains("cancel")) return WorkerState.Offline;
        }

        if (hasCredentials && kaggleResult is not null && (!kaggleResult.Started || kaggleResult.ExitCode != 0))
        {
            if (!kaggleResult.Started)
            {
                return WorkerState.Error;
            }

            var combined = kaggleResult.CombinedOutput.ToLowerInvariant();
            if (combined.Contains("404") || combined.Contains("kernel not found"))
            {
                return WorkerState.Offline;
            }

            return WorkerState.Error;
        }

        return WorkerState.Offline;
    }

    private static string? ParseKaggleStatus(string? rawOutput)
    {
        if (string.IsNullOrWhiteSpace(rawOutput))
        {
            return null;
        }

        // Typical CLI output: `<user>/<slug> has status "KernelWorkerStatus.RUNNING"`
        var marker = "has status \"";
        var start = rawOutput.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (start >= 0)
        {
            start += marker.Length;
            var end = rawOutput.IndexOf('"', start);
            if (end > start)
            {
                var status = rawOutput[start..end];
                var dot = status.LastIndexOf('.');
                return dot >= 0 && dot < status.Length - 1
                    ? status[(dot + 1)..].ToLowerInvariant()
                    : status.ToLowerInvariant();
            }
        }

        return null;
    }

    private string? ResolveWorkerTemplatePath(string fileName)
    {
        var candidates = new[]
        {
            Path.GetFullPath(Path.Combine(_env.ContentRootPath, "..", "worker", fileName)),
            Path.GetFullPath(Path.Combine(_env.ContentRootPath, "worker", fileName))
        };

        foreach (var candidate in candidates)
        {
            if (File.Exists(candidate))
            {
                return candidate;
            }
        }

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var probe = Path.Combine(dir.FullName, "worker", fileName);
            if (File.Exists(probe))
            {
                return probe;
            }

            dir = dir.Parent;
        }

        return null;
    }

    private static string RenderWorkerScript(
        string template,
        string modelName,
        AppConfig config,
        int idleTimeoutMinutes,
        string templateFileName)
    {
        var required = new[]
        {
            ModelPlaceholder,
            NgrokTokenPlaceholder,
            NgrokDomainPlaceholder,
            ApiKeyPlaceholder,
            IdleTimeoutPlaceholder
        };

        foreach (var placeholder in required)
        {
            if (!template.Contains(placeholder, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"worker/{templateFileName} is missing expected placeholder '{placeholder}'."
                );
            }
        }

        var staticDomain = AppConfig.NormalizeDomainHost(config.NgrokStaticDomain);

        // Escape values inside existing double-quoted Python string literals.
        return template
            .Replace(ModelPlaceholder, EscapeForPythonString(modelName), StringComparison.Ordinal)
            .Replace(NgrokTokenPlaceholder, EscapeForPythonString(config.NgrokAuthToken), StringComparison.Ordinal)
            .Replace(NgrokDomainPlaceholder, EscapeForPythonString(staticDomain), StringComparison.Ordinal)
            .Replace(ApiKeyPlaceholder, EscapeForPythonString(config.ApiKey), StringComparison.Ordinal)
            .Replace(IdleTimeoutPlaceholder, idleTimeoutMinutes.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal);
    }

    private static string EscapeForPythonString(string value)
    {
        var sb = new StringBuilder(value.Length + 8);
        foreach (var ch in value)
        {
            switch (ch)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (ch < 0x20 || ch > 0x7E)
                    {
                        sb.Append("\\u").Append(((int)ch).ToString("x4", CultureInfo.InvariantCulture));
                    }
                    else
                    {
                        sb.Append(ch);
                    }
                    break;
            }
        }

        return sb.ToString();
    }
}
