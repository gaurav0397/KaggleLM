using System.Text.Json.Serialization;

namespace KaggleLM.Api.Models;

/// <summary>
/// Persisted local configuration stored in config.json (gitignored).
/// </summary>
public sealed class AppConfig
{
    public string KaggleUsername { get; set; } = string.Empty;
    public string KaggleApiKey { get; set; } = string.Empty;
    public string NgrokAuthToken { get; set; } = string.Empty;
    public string NgrokStaticDomain { get; set; } = string.Empty;
    public string ApiKey { get; set; } = string.Empty;
    public int DefaultIdleTimeoutMinutes { get; set; } = 30;
    public string KernelSlug { get; set; } = "kagglelm-worker";
    public string VideoKernelSlug { get; set; } = "kagglelm-video-worker";
    public string ActiveMode { get; set; } = "llm";
    public string VideoProvider { get; set; } = "modal";
    public string ModalVideoEndpointUrl { get; set; } = "https://gauravjaiswal031997--kagglelm-wan22-wan22generator-generate.us-east.modal.run";
    public string ActiveModel { get; set; } = string.Empty;
    public string ActiveTunnelUrl { get; set; } = string.Empty;
    public DateTimeOffset? LastDeployedAtUtc { get; set; }
    public string ProjectRoot { get; set; } = string.Empty;

    public string ResolveTunnelUrl()
    {
        if (!string.IsNullOrWhiteSpace(ActiveTunnelUrl))
        {
            return NormalizeBaseUrl(ActiveTunnelUrl);
        }

        if (!string.IsNullOrWhiteSpace(NgrokStaticDomain))
        {
            return NormalizeBaseUrl(NgrokStaticDomain);
        }

        return string.Empty;
    }

    public static string NormalizeBaseUrl(string input)
    {
        var trimmed = input.Trim().TrimEnd('/');
        if (string.IsNullOrEmpty(trimmed))
        {
            return string.Empty;
        }

        if (!trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            trimmed = $"https://{trimmed}";
        }

        return trimmed;
    }

    public static string NormalizeDomainHost(string input)
    {
        var trimmed = input.Trim();
        if (trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            trimmed = trimmed["https://".Length..];
        }
        else if (trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            trimmed = trimmed["http://".Length..];
        }

        return trimmed.TrimEnd('/');
    }
}

/// <summary>
/// Masked view returned by GET /api/config so secret values are never exposed raw.
/// </summary>
public sealed record ConfigResponse(
    string KaggleUsername,
    string KaggleApiKey,
    bool HasKaggleApiKey,
    string NgrokAuthToken,
    bool HasNgrokAuthToken,
    string NgrokStaticDomain,
    string ApiKey,
    bool HasApiKey,
    int DefaultIdleTimeoutMinutes,
    string KernelSlug,
    string VideoKernelSlug,
    string ActiveMode,
    string VideoProvider,
    string ModalVideoEndpointUrl,
    string ActiveModel,
    string ActiveTunnelUrl,
    DateTimeOffset? LastDeployedAtUtc,
    string ProjectRoot
);

/// <summary>
/// Partial update payload accepted by POST /api/config.
/// Omitted/null secret fields preserve existing stored values.
/// </summary>
public sealed record ConfigUpdateRequest(
    string? KaggleUsername,
    string? KaggleApiKey,
    string? NgrokAuthToken,
    string? NgrokStaticDomain,
    string? ApiKey,
    bool? RegenerateApiKey,
    int? DefaultIdleTimeoutMinutes,
    string? KernelSlug,
    string? VideoKernelSlug,
    string? ActiveMode,
    string? VideoProvider,
    string? ModalVideoEndpointUrl,
    string? ActiveTunnelUrl,
    string? ProjectRoot
);

public sealed record DeployRequest(
    string? ModelName,
    int? IdleTimeoutMinutes,
    string? Mode = null
);

public sealed record DeployResponse(
    bool Success,
    string KernelId,
    string ModelName,
    int IdleTimeoutMinutes,
    string BundlePath,
    string? ExpectedTunnelUrl,
    string Message,
    string? CliOutput
);

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum WorkerState
{
    Offline,
    Queued,
    Booting,
    Online,
    Error
}

public sealed record StatusResponse(
    WorkerState State,
    string? KernelId,
    string? KaggleStatus,
    string? TunnelUrl,
    string? Model,
    int? UptimeSeconds,
    int? IdleSecondsRemaining,
    DateTimeOffset? LastDeployedAtUtc,
    string Message,
    string? RawKaggleOutput,
    string Mode = "llm",
    string? ActiveJobId = null
);

public sealed record StopResponse(
    bool Success,
    string? TunnelUrl,
    string Message
);

public sealed record WorkerHealthPayload(
    [property: JsonPropertyName("status")] string? Status,
    [property: JsonPropertyName("model")] string? Model,
    [property: JsonPropertyName("uptime_seconds")] int? UptimeSeconds,
    [property: JsonPropertyName("idle_seconds_remaining")] int? IdleSecondsRemaining,
    [property: JsonPropertyName("mode")] string? Mode = null,
    [property: JsonPropertyName("active_job_id")] string? ActiveJobId = null,
    [property: JsonPropertyName("error")] string? Error = null
);

public sealed record ProcessResult(
    bool Started,
    int ExitCode,
    string StdOut,
    string StdErr
)
{
    public string CombinedOutput =>
        string.Join(
            Environment.NewLine,
            new[] { StdOut.Trim(), StdErr.Trim() }.Where(s => s.Length > 0)
        );
}

// ---------------------------------------------------------------------------
// Workspace & Terminal DTOs
// ---------------------------------------------------------------------------
public sealed record WorkspaceOpenRequest(string Path);

public sealed record WorkspaceOpenResponse(
    string ProjectRoot,
    string Name,
    int EntryCount
);

public sealed record WorkspaceNode(
    string Name,
    string Path,
    string Type,
    long? SizeBytes,
    List<WorkspaceNode>? Children
);

public sealed record WorkspaceTreeResponse(
    string ProjectRoot,
    string Name,
    List<WorkspaceNode> Tree,
    bool Truncated
);

public sealed record WorkspaceFileResponse(
    string Path,
    string FullPath,
    string Content,
    long SizeBytes
);

public sealed record WorkspaceWriteRequest(
    string Path,
    string Content
);

public sealed record WorkspaceWriteResponse(
    string Path,
    bool Created,
    string OldContent,
    string NewContent,
    long SizeBytes
);

public sealed record TerminalRunRequest(
    string Command,
    string? Cwd,
    int? TimeoutSeconds
);

public sealed record TerminalRunResponse(
    string Command,
    string Cwd,
    int ExitCode,
    string StdOut,
    string StdErr,
    long DurationMs,
    bool TimedOut,
    string Shell
);
