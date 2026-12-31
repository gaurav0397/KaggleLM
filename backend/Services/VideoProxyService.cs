using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.RegularExpressions;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

public sealed class VideoProxyService
{
    public const string VideoClientName = "WorkerVideo";
    private static readonly Regex JobIdValidator = new("^[a-zA-Z0-9_-]{4,64}$", RegexOptions.Compiled);

    private readonly ConfigService _configService;
    private readonly WorkspaceService _workspaceService;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<VideoProxyService> _logger;

    public VideoProxyService(
        ConfigService configService,
        WorkspaceService workspaceService,
        IHttpClientFactory httpClientFactory,
        ILogger<VideoProxyService> logger)
    {
        _configService = configService;
        _workspaceService = workspaceService;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    public async Task<IResult> GenerateAsync(HttpContext context, string? provider, CancellationToken ct)
    {
        var (ok, baseUrl, apiKey, isModal, errorResult) = await ResolveVideoTargetAsync(provider, ct);
        if (!ok) return errorResult!;

        using var bodyReader = new StreamReader(context.Request.Body);
        var rawJson = await bodyReader.ReadToEndAsync(ct);
        if (string.IsNullOrWhiteSpace(rawJson))
        {
            return Results.BadRequest(new { message = "Request JSON body is required." });
        }

        var client = _httpClientFactory.CreateClient(VideoClientName);
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/generate")
        {
            Content = new StringContent(rawJson, System.Text.Encoding.UTF8, "application/json")
        };
        if (!isModal)
        {
            AttachAuthHeaders(req, apiKey);
        }

        return await ForwardJsonResponseAsync(client, req, baseUrl, ct);
    }

    public async Task GenerateModalAsync(
        HttpContext context,
        bool saveToWorkspace,
        CancellationToken ct)
    {
        var config = await _configService.GetAsync(ct);
        var endpointUrl = string.IsNullOrWhiteSpace(config.ModalVideoEndpointUrl)
            ? string.Empty
            : AppConfig.NormalizeBaseUrl(config.ModalVideoEndpointUrl);

        if (string.IsNullOrWhiteSpace(endpointUrl))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsJsonAsync(
                new { message = "Modal Video Endpoint URL is not configured. Save it in Settings first." }, ct);
            return;
        }

        using var bodyReader = new StreamReader(context.Request.Body);
        var rawJson = await bodyReader.ReadToEndAsync(ct);
        if (string.IsNullOrWhiteSpace(rawJson))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsJsonAsync(new { message = "Request JSON body is required." }, ct);
            return;
        }

        var client = _httpClientFactory.CreateClient(VideoClientName);
        using var req = new HttpRequestMessage(HttpMethod.Post, endpointUrl)
        {
            Content = new StringContent(rawJson, System.Text.Encoding.UTF8, "application/json")
        };

        _logger.LogInformation("Forwarding Wan 2.2 video generation request to Modal endpoint: {Endpoint}", endpointUrl);

        HttpResponseMessage upstream;
        try
        {
            upstream = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Modal video request to {Endpoint} failed.", endpointUrl);
            context.Response.StatusCode = StatusCodes.Status502BadGateway;
            await context.Response.WriteAsJsonAsync(
                new { message = $"Could not reach Modal endpoint: {ex.Message}" }, ct);
            return;
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            context.Response.StatusCode = StatusCodes.Status504GatewayTimeout;
            await context.Response.WriteAsJsonAsync(
                new { message = "Timed out waiting for Modal Wan 2.2 video generation (15 min limit)." }, ct);
            return;
        }

        using (upstream)
        {
            if (!upstream.IsSuccessStatusCode)
            {
                var errBody = await upstream.Content.ReadAsStringAsync(ct);
                context.Response.StatusCode = (int)upstream.StatusCode;
                context.Response.ContentType = "application/json";
                await context.Response.WriteAsync(
                    string.IsNullOrWhiteSpace(errBody)
                        ? JsonSerializer.Serialize(new { message = $"Modal returned HTTP {(int)upstream.StatusCode}" })
                        : errBody,
                    ct);
                return;
            }

            if (saveToWorkspace)
            {
                string root;
                try
                {
                    root = await _workspaceService.RequireActiveRootAsync(ct);
                }
                catch (InvalidOperationException ex)
                {
                    context.Response.StatusCode = StatusCodes.Status400BadRequest;
                    await context.Response.WriteAsJsonAsync(new { message = ex.Message }, ct);
                    return;
                }

                var outputDir = Path.Combine(root, "generated_videos");
                Directory.CreateDirectory(outputDir);
                var fileName = $"modal-wan22-{Guid.NewGuid():N}.mp4";
                var fullPath = Path.GetFullPath(Path.Combine(outputDir, fileName));

                await using (var remoteStream = await upstream.Content.ReadAsStreamAsync(ct))
                await using (var fileStream = File.Create(fullPath))
                {
                    await remoteStream.CopyToAsync(fileStream, ct);
                }

                var sizeBytes = new FileInfo(fullPath).Length;
                var relativePath = $"generated_videos/{fileName}";
                _logger.LogInformation("Saved Modal video to workspace: {Path} ({Bytes} bytes)", relativePath, sizeBytes);

                await context.Response.WriteAsJsonAsync(new
                {
                    saved = true,
                    path = relativePath,
                    fullPath,
                    sizeBytes
                }, ct);
                return;
            }

            context.Response.StatusCode = StatusCodes.Status200OK;
            context.Response.ContentType = "video/mp4";
            context.Response.Headers.ContentDisposition = "inline; filename=\"kagglelm-modal-wan22.mp4\"";
            if (upstream.Content.Headers.ContentLength.HasValue)
            {
                context.Response.ContentLength = upstream.Content.Headers.ContentLength.Value;
            }

            await using var stream = await upstream.Content.ReadAsStreamAsync(ct);
            await stream.CopyToAsync(context.Response.Body, ct);
        }
    }

    public async Task SaveClipBytesAsync(HttpContext context, string? fileNameHint, CancellationToken ct)
    {
        string root;
        try
        {
            root = await _workspaceService.RequireActiveRootAsync(ct);
        }
        catch (InvalidOperationException ex)
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsJsonAsync(new { message = ex.Message }, ct);
            return;
        }

        var safeName = string.IsNullOrWhiteSpace(fileNameHint)
            ? $"modal-wan22-{Guid.NewGuid():N}.mp4"
            : Regex.Replace(Path.GetFileName(fileNameHint), "[^a-zA-Z0-9._-]", "-");
        if (!safeName.EndsWith(".mp4", StringComparison.OrdinalIgnoreCase))
        {
            safeName += ".mp4";
        }

        var outputDir = Path.Combine(root, "generated_videos");
        Directory.CreateDirectory(outputDir);
        var fullPath = Path.GetFullPath(Path.Combine(outputDir, safeName));

        await using (var fileStream = File.Create(fullPath))
        {
            await context.Request.Body.CopyToAsync(fileStream, ct);
        }

        var sizeBytes = new FileInfo(fullPath).Length;
        var relativePath = $"generated_videos/{safeName}";
        await context.Response.WriteAsJsonAsync(new
        {
            saved = true,
            path = relativePath,
            fullPath,
            sizeBytes
        }, ct);
    }

    public async Task<IResult> GetStatusAsync(string jobId, string? provider, CancellationToken ct)
    {
        if (!JobIdValidator.IsMatch(jobId))
        {
            return Results.BadRequest(new { message = "Invalid jobId format." });
        }

        var (ok, baseUrl, apiKey, isModal, errorResult) = await ResolveVideoTargetAsync(provider, ct);
        if (!ok) return errorResult!;

        var client = _httpClientFactory.CreateClient(VideoClientName);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/status/{jobId}");
        if (!isModal)
        {
            AttachAuthHeaders(req, apiKey);
        }

        return await ForwardJsonResponseAsync(client, req, baseUrl, ct);
    }

    public async Task DownloadAsync(
        HttpContext context,
        string jobId,
        bool saveToWorkspace,
        string? provider,
        CancellationToken ct)
    {
        if (!JobIdValidator.IsMatch(jobId))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsJsonAsync(new { message = "Invalid jobId format." }, ct);
            return;
        }

        var (ok, baseUrl, apiKey, isModal, _) = await ResolveVideoTargetAsync(provider, ct);
        if (!ok)
        {
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            await context.Response.WriteAsJsonAsync(
                new { message = "No active video endpoint URL is configured. Check Settings." }, ct);
            return;
        }

        var client = _httpClientFactory.CreateClient(VideoClientName);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/download/{jobId}");
        if (!isModal)
        {
            AttachAuthHeaders(req, apiKey);
        }

        HttpResponseMessage upstream;
        try
        {
            upstream = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Video download failed for job {JobId}.", jobId);
            context.Response.StatusCode = StatusCodes.Status502BadGateway;
            await context.Response.WriteAsJsonAsync(
                new { message = $"Could not reach video worker at {baseUrl}: {ex.Message}" }, ct);
            return;
        }

        using (upstream)
        {
            if (!upstream.IsSuccessStatusCode)
            {
                var errBody = await upstream.Content.ReadAsStringAsync(ct);
                context.Response.StatusCode = (int)upstream.StatusCode;
                context.Response.ContentType = "application/json";
                await context.Response.WriteAsync(
                    string.IsNullOrWhiteSpace(errBody)
                        ? JsonSerializer.Serialize(new { message = $"Worker returned HTTP {(int)upstream.StatusCode}" })
                        : errBody,
                    ct);
                return;
            }

            if (saveToWorkspace)
            {
                string root;
                try
                {
                    root = await _workspaceService.RequireActiveRootAsync(ct);
                }
                catch (InvalidOperationException ex)
                {
                    context.Response.StatusCode = StatusCodes.Status400BadRequest;
                    await context.Response.WriteAsJsonAsync(new { message = ex.Message }, ct);
                    return;
                }

                var outputDir = Path.Combine(root, "generated_videos");
                Directory.CreateDirectory(outputDir);
                var fileName = $"wan22-{jobId}.mp4";
                var fullPath = Path.GetFullPath(Path.Combine(outputDir, fileName));

                await using (var remoteStream = await upstream.Content.ReadAsStreamAsync(ct))
                await using (var fileStream = File.Create(fullPath))
                {
                    await remoteStream.CopyToAsync(fileStream, ct);
                }

                var sizeBytes = new FileInfo(fullPath).Length;
                var relativePath = $"generated_videos/{fileName}";
                _logger.LogInformation("Saved generated video to workspace: {Path} ({Bytes} bytes)", relativePath, sizeBytes);

                await context.Response.WriteAsJsonAsync(new
                {
                    saved = true,
                    path = relativePath,
                    fullPath,
                    sizeBytes
                }, ct);
                return;
            }

            context.Response.StatusCode = StatusCodes.Status200OK;
            context.Response.ContentType = "video/mp4";
            context.Response.Headers.ContentDisposition = $"inline; filename=\"kagglelm-{jobId}.mp4\"";
            if (upstream.Content.Headers.ContentLength.HasValue)
            {
                context.Response.ContentLength = upstream.Content.Headers.ContentLength.Value;
            }

            await using var stream = await upstream.Content.ReadAsStreamAsync(ct);
            await stream.CopyToAsync(context.Response.Body, ct);
        }
    }

    private string? _lastKnownTunnelUrl;

    private async Task<(bool Ok, string BaseUrl, string ApiKey, bool IsModal, IResult? ErrorResult)> ResolveVideoTargetAsync(
        string? requestedProvider,
        CancellationToken ct)
    {
        var config = await _configService.GetAsync(ct);
        var provider = ConfigService.NormalizeVideoProvider(requestedProvider ?? config.VideoProvider);
        if (provider == "modal")
        {
            var endpoint = string.IsNullOrWhiteSpace(config.ModalVideoEndpointUrl)
                ? string.Empty
                : AppConfig.NormalizeBaseUrl(config.ModalVideoEndpointUrl);
            if (string.IsNullOrWhiteSpace(endpoint))
            {
                return (false, string.Empty, string.Empty, true, Results.Json(
                    new { message = "Modal Video Endpoint URL is not configured. Save it in Settings first." },
                    statusCode: StatusCodes.Status400BadRequest));
            }

            return (true, endpoint.TrimEnd('/'), string.Empty, true, null);
        }

        var tunnelUrl = config.ResolveTunnelUrl();
        if (!string.IsNullOrWhiteSpace(tunnelUrl))
        {
            _lastKnownTunnelUrl = tunnelUrl;
        }
        else if (!string.IsNullOrWhiteSpace(_lastKnownTunnelUrl))
        {
            tunnelUrl = _lastKnownTunnelUrl;
        }

        if (string.IsNullOrWhiteSpace(tunnelUrl))
        {
            return (false, string.Empty, string.Empty, false, Results.Json(
                new { message = "No active video worker tunnel URL is configured. Deploy Wan 2.2 Video mode or set activeTunnelUrl in Settings." },
                statusCode: StatusCodes.Status503ServiceUnavailable));
        }

        return (true, tunnelUrl.TrimEnd('/'), config.ApiKey, false, null);
    }

    private static void AttachAuthHeaders(HttpRequestMessage req, string apiKey)
    {
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        req.Headers.TryAddWithoutValidation("ngrok-skip-browser-warning", "true");
    }

    private async Task<IResult> ForwardJsonResponseAsync(
        HttpClient client,
        HttpRequestMessage req,
        string tunnelUrl,
        CancellationToken ct)
    {
        try
        {
            using var resp = await client.SendAsync(req, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            return Results.Content(
                content: string.IsNullOrWhiteSpace(body) ? "{}" : body,
                contentType: "application/json",
                statusCode: (int)resp.StatusCode
            );
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Video worker request to {TunnelUrl} failed.", tunnelUrl);
            return Results.Json(
                new { message = $"Could not reach video worker at {tunnelUrl}: {ex.Message}" },
                statusCode: StatusCodes.Status502BadGateway);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return Results.Json(
                new { message = $"Timed out contacting video worker at {tunnelUrl}." },
                statusCode: StatusCodes.Status504GatewayTimeout);
        }
    }
}
