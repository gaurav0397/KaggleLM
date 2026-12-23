using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace KaggleLM.Api.Services;

public sealed class ProxyService
{
    public const string ProxyClientName = "WorkerProxy";
    private const int StreamBufferSize = 8192;

    private static readonly HashSet<string> HopByHopHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Connection",
        "Keep-Alive",
        "Proxy-Authenticate",
        "Proxy-Authorization",
        "TE",
        "Trailer",
        "Transfer-Encoding",
        "Upgrade",
        "Host",
        "Content-Length"
    };

    private readonly ConfigService _configService;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<ProxyService> _logger;

    public ProxyService(
        ConfigService configService,
        IHttpClientFactory httpClientFactory,
        ILogger<ProxyService> logger)
    {
        _configService = configService;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    public async Task ProxyOpenAiAsync(HttpContext context, string upstreamPath)
    {
        var config = await _configService.GetAsync(context.RequestAborted);
        var tunnelUrl = config.ResolveTunnelUrl();

        if (string.IsNullOrWhiteSpace(tunnelUrl))
        {
            await WriteOpenAiErrorAsync(
                context,
                StatusCodes.Status503ServiceUnavailable,
                "No active KaggleLM worker tunnel URL is configured. Deploy a worker or set activeTunnelUrl via POST /api/config."
            );
            return;
        }

        var targetUri = $"{tunnelUrl}{upstreamPath}{context.Request.QueryString}";
        using var upstreamRequest = new HttpRequestMessage(new HttpMethod(context.Request.Method), targetUri);

        // Attach the worker Bearer token automatically so IDEs/frontends don't need to manage it.
        upstreamRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", config.ApiKey);
        upstreamRequest.Headers.TryAddWithoutValidation("ngrok-skip-browser-warning", "true");

        if (HasBody(context.Request.Method))
        {
            var streamContent = new StreamContent(context.Request.Body);
            if (!string.IsNullOrWhiteSpace(context.Request.ContentType) &&
                MediaTypeHeaderValue.TryParse(context.Request.ContentType, out var parsedMediaType))
            {
                streamContent.Headers.ContentType = parsedMediaType;
            }
            else
            {
                streamContent.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            }

            upstreamRequest.Content = streamContent;
        }

        // Forward safe non-hop-by-hop request headers (excluding Authorization, which we override).
        foreach (var header in context.Request.Headers)
        {
            if (HopByHopHeaders.Contains(header.Key) ||
                string.Equals(header.Key, "Authorization", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(header.Key, "Content-Type", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            upstreamRequest.Headers.TryAddWithoutValidation(header.Key, header.Value.ToArray());
        }

        var client = _httpClientFactory.CreateClient(ProxyClientName);
        HttpResponseMessage upstreamResponse;

        try
        {
            upstreamResponse = await client.SendAsync(
                upstreamRequest,
                HttpCompletionOption.ResponseHeadersRead,
                context.RequestAborted
            );
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Proxy request to {TargetUri} failed.", targetUri);
            await WriteOpenAiErrorAsync(
                context,
                StatusCodes.Status502BadGateway,
                $"Failed to connect to active Kaggle worker at {tunnelUrl}: {ex.Message}"
            );
            return;
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            return;
        }

        using (upstreamResponse)
        {
            context.Response.StatusCode = (int)upstreamResponse.StatusCode;

            foreach (var header in upstreamResponse.Headers)
            {
                if (!HopByHopHeaders.Contains(header.Key))
                {
                    context.Response.Headers[header.Key] = header.Value.ToArray();
                }
            }

            foreach (var header in upstreamResponse.Content.Headers)
            {
                if (!HopByHopHeaders.Contains(header.Key))
                {
                    context.Response.Headers[header.Key] = header.Value.ToArray();
                }
            }

            var contentType = upstreamResponse.Content.Headers.ContentType?.MediaType;
            var isSse = string.Equals(contentType, "text/event-stream", StringComparison.OrdinalIgnoreCase);

            await using var upstreamStream = await upstreamResponse.Content.ReadAsStreamAsync(context.RequestAborted);

            if (isSse)
            {
                context.Response.Headers.CacheControl = "no-cache";
                context.Response.Headers["X-Accel-Buffering"] = "no";
                context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();

                var buffer = new byte[StreamBufferSize];
                try
                {
                    while (true)
                    {
                        var bytesRead = await upstreamStream.ReadAsync(buffer.AsMemory(0, buffer.Length), context.RequestAborted);
                        if (bytesRead <= 0)
                        {
                            break;
                        }

                        await context.Response.Body.WriteAsync(buffer.AsMemory(0, bytesRead), context.RequestAborted);
                        await context.Response.Body.FlushAsync(context.RequestAborted);
                    }
                }
                catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
                {
                    // Client disconnected mid-stream.
                }
            }
            else
            {
                await upstreamStream.CopyToAsync(context.Response.Body, context.RequestAborted);
            }
        }
    }

    private static bool HasBody(string method) =>
        HttpMethods.IsPost(method) ||
        HttpMethods.IsPut(method) ||
        HttpMethods.IsPatch(method);

    private static async Task WriteOpenAiErrorAsync(HttpContext context, int statusCode, string message)
    {
        if (context.Response.HasStarted)
        {
            return;
        }

        context.Response.StatusCode = statusCode;
        context.Response.ContentType = "application/json";
        var payload = new
        {
            error = new
            {
                message,
                type = "server_error",
                code = statusCode
            }
        };
        await context.Response.WriteAsync(JsonSerializer.Serialize(payload), context.RequestAborted);
    }
}
