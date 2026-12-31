using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

public sealed class ConfigService
{
    private const string MaskedPlaceholder = "••••••••";
    private const int MinIdleTimeoutMinutes = 0;
    private const int MaxIdleTimeoutMinutes = 720; // Kaggle max session = 12 hours

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private static readonly Regex SlugSanitizer = new("[^a-z0-9-]+", RegexOptions.Compiled);

    private readonly string _configPath;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private readonly ILogger<ConfigService> _logger;
    private AppConfig? _cached;

    public ConfigService(IHostEnvironment env, ILogger<ConfigService> logger)
    {
        _configPath = Path.Combine(env.ContentRootPath, "config.json");
        _logger = logger;
    }

    public string ConfigPath => _configPath;

    public async Task<AppConfig> GetAsync(CancellationToken ct = default)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var config = await LoadOrCreateLockedAsync(ct);
            return Clone(config);
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<ConfigResponse> GetMaskedAsync(CancellationToken ct = default)
    {
        var config = await GetAsync(ct);
        return ToMaskedResponse(config);
    }

    public async Task<ConfigResponse> UpdateAsync(ConfigUpdateRequest request, CancellationToken ct = default)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var config = await LoadOrCreateLockedAsync(ct);

            if (request.KaggleUsername is not null)
            {
                config.KaggleUsername = request.KaggleUsername.Trim();
            }

            if (request.KaggleApiKey is not null && !IsMaskedValue(request.KaggleApiKey, config.KaggleApiKey))
            {
                config.KaggleApiKey = request.KaggleApiKey.Trim();
            }

            if (request.NgrokAuthToken is not null && !IsMaskedValue(request.NgrokAuthToken, config.NgrokAuthToken))
            {
                config.NgrokAuthToken = request.NgrokAuthToken.Trim();
            }

            if (request.NgrokStaticDomain is not null)
            {
                config.NgrokStaticDomain = AppConfig.NormalizeDomainHost(request.NgrokStaticDomain);
            }

            if (request.RegenerateApiKey == true)
            {
                config.ApiKey = GenerateApiKey();
            }
            else if (request.ApiKey is not null && !IsMaskedValue(request.ApiKey, config.ApiKey))
            {
                var trimmedKey = request.ApiKey.Trim();
                config.ApiKey = string.IsNullOrEmpty(trimmedKey) ? GenerateApiKey() : trimmedKey;
            }

            if (request.DefaultIdleTimeoutMinutes.HasValue)
            {
                config.DefaultIdleTimeoutMinutes = Math.Clamp(
                    request.DefaultIdleTimeoutMinutes.Value,
                    MinIdleTimeoutMinutes,
                    MaxIdleTimeoutMinutes
                );
            }

            if (request.KernelSlug is not null)
            {
                config.KernelSlug = SanitizeSlug(request.KernelSlug);
            }

            if (request.VideoKernelSlug is not null)
            {
                config.VideoKernelSlug = SanitizeSlug(request.VideoKernelSlug, "kagglelm-video-worker");
            }

            if (request.ActiveMode is not null)
            {
                config.ActiveMode = NormalizeMode(request.ActiveMode);
            }

            if (request.VideoProvider is not null)
            {
                config.VideoProvider = NormalizeVideoProvider(request.VideoProvider);
            }

            if (request.ModalVideoEndpointUrl is not null)
            {
                config.ModalVideoEndpointUrl = string.IsNullOrWhiteSpace(request.ModalVideoEndpointUrl)
                    ? string.Empty
                    : AppConfig.NormalizeBaseUrl(request.ModalVideoEndpointUrl);
            }

            if (request.ActiveTunnelUrl is not null)
            {
                config.ActiveTunnelUrl = string.IsNullOrWhiteSpace(request.ActiveTunnelUrl)
                    ? string.Empty
                    : AppConfig.NormalizeBaseUrl(request.ActiveTunnelUrl);
            }

            if (request.ProjectRoot is not null)
            {
                config.ProjectRoot = request.ProjectRoot.Trim();
            }

            await SaveLockedAsync(config, ct);
            return ToMaskedResponse(config);
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task MutateAsync(Action<AppConfig> mutator, CancellationToken ct = default)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var config = await LoadOrCreateLockedAsync(ct);
            mutator(config);
            await SaveLockedAsync(config, ct);
        }
        finally
        {
            _lock.Release();
        }
    }

    /// <summary>
    /// Persists a confirmed active tunnel URL (e.g. from READY_URL= or a successful /health probe)
    /// to config.json only when it has changed, so it survives restarts without unnecessary disk writes.
    /// </summary>
    public async Task SaveActiveTunnelUrlIfChangedAsync(string rawUrl, CancellationToken ct = default)
    {
        var normalized = AppConfig.NormalizeBaseUrl(rawUrl);
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return;
        }

        await _lock.WaitAsync(ct);
        try
        {
            var config = await LoadOrCreateLockedAsync(ct);
            if (string.Equals(config.ActiveTunnelUrl, normalized, StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            config.ActiveTunnelUrl = normalized;
            await SaveLockedAsync(config, ct);
            _logger.LogInformation("Persisted active tunnel URL to config.json: {TunnelUrl}", normalized);
        }
        finally
        {
            _lock.Release();
        }
    }

    private async Task<AppConfig> LoadOrCreateLockedAsync(CancellationToken ct)
    {
        if (_cached is not null)
        {
            return _cached;
        }

        AppConfig? loaded = null;
        if (File.Exists(_configPath))
        {
            try
            {
                await using var stream = File.OpenRead(_configPath);
                loaded = await JsonSerializer.DeserializeAsync<AppConfig>(stream, JsonOptions, ct);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to read config.json; initializing fresh configuration.");
            }
        }

        var needsSave = loaded is null;
        var config = loaded ?? new AppConfig();

        if (string.IsNullOrWhiteSpace(config.ApiKey))
        {
            config.ApiKey = GenerateApiKey();
            needsSave = true;
        }

        if (string.IsNullOrWhiteSpace(config.KernelSlug))
        {
            config.KernelSlug = "kagglelm-worker";
            needsSave = true;
        }

        if (string.IsNullOrWhiteSpace(config.VideoKernelSlug))
        {
            config.VideoKernelSlug = "kagglelm-video-worker";
            needsSave = true;
        }

        var normalizedMode = NormalizeMode(config.ActiveMode);
        if (!string.Equals(config.ActiveMode, normalizedMode, StringComparison.Ordinal))
        {
            config.ActiveMode = normalizedMode;
            needsSave = true;
        }

        var normalizedProvider = NormalizeVideoProvider(config.VideoProvider);
        if (!string.Equals(config.VideoProvider, normalizedProvider, StringComparison.Ordinal))
        {
            config.VideoProvider = normalizedProvider;
            needsSave = true;
        }

        if (string.IsNullOrWhiteSpace(config.ModalVideoEndpointUrl))
        {
            config.ModalVideoEndpointUrl = "https://gauravjaiswal031997--kagglelm-wan22-wan22generator-generate.us-east.modal.run";
            needsSave = true;
        }

        config.DefaultIdleTimeoutMinutes = Math.Clamp(
            config.DefaultIdleTimeoutMinutes,
            MinIdleTimeoutMinutes,
            MaxIdleTimeoutMinutes
        );

        _cached = config;
        if (needsSave)
        {
            await SaveLockedAsync(config, ct);
        }

        return config;
    }

    private async Task SaveLockedAsync(AppConfig config, CancellationToken ct)
    {
        var directory = Path.GetDirectoryName(_configPath);
        if (!string.IsNullOrEmpty(directory))
        {
            Directory.CreateDirectory(directory);
        }

        var tempPath = _configPath + ".tmp";
        var json = JsonSerializer.Serialize(config, JsonOptions);
        await File.WriteAllTextAsync(tempPath, json, ct);
        File.Move(tempPath, _configPath, overwrite: true);
        _cached = Clone(config);
    }

    public static string MaskSecret(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        if (value.Length <= 8)
        {
            return MaskedPlaceholder;
        }

        return $"{value[..4]}...{value[^4..]}";
    }

    private static bool IsMaskedValue(string candidate, string existing)
    {
        if (string.IsNullOrWhiteSpace(existing))
        {
            return false;
        }

        var trimmed = candidate.Trim();
        return trimmed == MaskedPlaceholder ||
               string.Equals(trimmed, MaskSecret(existing), StringComparison.Ordinal);
    }

    private static string GenerateApiKey()
    {
        var bytes = RandomNumberGenerator.GetBytes(24);
        return $"klm_{Convert.ToHexString(bytes).ToLowerInvariant()}";
    }

    private static string SanitizeSlug(string raw, string fallback = "kagglelm-worker")
    {
        var lowered = raw.Trim().ToLowerInvariant();
        var cleaned = SlugSanitizer.Replace(lowered, "-").Trim('-');
        return string.IsNullOrWhiteSpace(cleaned) ? fallback : cleaned;
    }

    public static string NormalizeMode(string? raw) =>
        string.Equals(raw?.Trim(), "video", StringComparison.OrdinalIgnoreCase) ? "video" : "llm";

    public static string NormalizeVideoProvider(string? raw) =>
        string.Equals(raw?.Trim(), "kaggle", StringComparison.OrdinalIgnoreCase) ? "kaggle" : "modal";

    private static ConfigResponse ToMaskedResponse(AppConfig config) =>
        new(
            KaggleUsername: config.KaggleUsername,
            KaggleApiKey: MaskSecret(config.KaggleApiKey),
            HasKaggleApiKey: !string.IsNullOrWhiteSpace(config.KaggleApiKey),
            NgrokAuthToken: MaskSecret(config.NgrokAuthToken),
            HasNgrokAuthToken: !string.IsNullOrWhiteSpace(config.NgrokAuthToken),
            NgrokStaticDomain: config.NgrokStaticDomain,
            ApiKey: MaskSecret(config.ApiKey),
            HasApiKey: !string.IsNullOrWhiteSpace(config.ApiKey),
            DefaultIdleTimeoutMinutes: config.DefaultIdleTimeoutMinutes,
            KernelSlug: config.KernelSlug,
            VideoKernelSlug: config.VideoKernelSlug,
            ActiveMode: NormalizeMode(config.ActiveMode),
            VideoProvider: NormalizeVideoProvider(config.VideoProvider),
            ModalVideoEndpointUrl: config.ModalVideoEndpointUrl,
            ActiveModel: config.ActiveModel,
            ActiveTunnelUrl: config.ResolveTunnelUrl(),
            LastDeployedAtUtc: config.LastDeployedAtUtc,
            ProjectRoot: config.ProjectRoot
        );

    private static AppConfig Clone(AppConfig source) =>
        new()
        {
            KaggleUsername = source.KaggleUsername,
            KaggleApiKey = source.KaggleApiKey,
            NgrokAuthToken = source.NgrokAuthToken,
            NgrokStaticDomain = source.NgrokStaticDomain,
            ApiKey = source.ApiKey,
            DefaultIdleTimeoutMinutes = source.DefaultIdleTimeoutMinutes,
            KernelSlug = source.KernelSlug,
            VideoKernelSlug = source.VideoKernelSlug,
            ActiveMode = source.ActiveMode,
            VideoProvider = source.VideoProvider,
            ModalVideoEndpointUrl = source.ModalVideoEndpointUrl,
            ActiveModel = source.ActiveModel,
            ActiveTunnelUrl = source.ActiveTunnelUrl,
            LastDeployedAtUtc = source.LastDeployedAtUtc,
            ProjectRoot = source.ProjectRoot
        };
}
