using KaggleLM.Api;
using KaggleLM.Api.Models;
using KaggleLM.Api.Services;

var app = KaggleLmHost.CreateWebApplication(args);
app.Run();

namespace KaggleLM.Api
{
    /// <summary>
    /// Host customization options used when embedding the backend inside KaggleLM.Desktop.
    /// </summary>
    public sealed class KaggleLmHostOptions
    {
        public string? Urls { get; init; }
        public string? ContentRootPath { get; init; }
        public string? WebRootPath { get; init; }
        public Func<CancellationToken, Task<string?>>? NativeFolderPicker { get; init; }
    }

    /// <summary>
    /// Reusable entry point so standalone `dotnet run` and the WPF WebView2 desktop shell
    /// share the exact same Minimal API pipeline.
    /// </summary>
    public static class KaggleLmHost
    {
        private const string LocalCorsPolicy = "LocalDev";

        public static WebApplication CreateWebApplication(
            string[] args,
            KaggleLmHostOptions? options = null)
        {
            var webOptions = new WebApplicationOptions
            {
                Args = args,
                ContentRootPath = options?.ContentRootPath,
                WebRootPath = options?.WebRootPath
            };

            var builder = WebApplication.CreateBuilder(webOptions);

            // Priority: explicit host option -> ASPNETCORE_URLS -> appsettings "Urls" -> default :5000
            if (!string.IsNullOrWhiteSpace(options?.Urls))
            {
                builder.WebHost.UseUrls(options.Urls);
            }
            else if (string.IsNullOrWhiteSpace(builder.Configuration["Urls"]) &&
                     string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("ASPNETCORE_URLS")))
            {
                builder.WebHost.UseUrls("http://127.0.0.1:5000");
            }

            builder.Services.AddCors(cors =>
            {
                cors.AddPolicy(LocalCorsPolicy, policy =>
                {
                    policy.WithOrigins(
                            "http://localhost:5173",
                            "http://127.0.0.1:5173")
                        .AllowAnyHeader()
                        .AllowAnyMethod();
                });
            });

            // Services
            builder.Services.AddSingleton<ConfigService>();
            builder.Services.AddSingleton<KaggleProcessService>();
            builder.Services.AddSingleton<DeployService>();
            builder.Services.AddSingleton<ProxyService>();
            builder.Services.AddSingleton<WorkspaceService>();
            builder.Services.AddSingleton<TerminalService>();
            builder.Services.AddSingleton<VideoProxyService>();

            // Named HttpClients
            builder.Services.AddHttpClient(DeployService.HealthClientName, client =>
            {
                client.Timeout = TimeSpan.FromSeconds(5);
            });

            builder.Services.AddHttpClient(VideoProxyService.VideoClientName, client =>
            {
                // Serverless Modal cold start + Wan 2.2 render / MP4 stream can take several minutes.
                client.Timeout = TimeSpan.FromMinutes(15);
            });

            builder.Services.AddHttpClient(ProxyService.ProxyClientName, client =>
            {
                // Long LLM generations (and SSE streams) must not hit the default 100s HttpClient timeout.
                client.Timeout = Timeout.InfiniteTimeSpan;
            });

            var app = builder.Build();
            var hasBundledUi =
                !string.IsNullOrWhiteSpace(app.Environment.WebRootPath) &&
                File.Exists(Path.Combine(app.Environment.WebRootPath, "index.html"));

            app.UseCors(LocalCorsPolicy);

            if (hasBundledUi)
            {
                app.UseDefaultFiles();
                app.UseStaticFiles(new StaticFileOptions
                {
                    OnPrepareResponse = ctx =>
                    {
                        // Never let WebView2 cache index.html across rebuilds (hashed assets stay fast).
                        if (ctx.File.Name.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
                        {
                            ctx.Context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
                            ctx.Context.Response.Headers.Pragma = "no-cache";
                        }
                    }
                });
            }

            // Local readiness probe for KaggleLM.Desktop before initializing WebView2.
            app.MapGet("/health", () => Results.Ok(new
            {
                status = "ok",
                service = "KaggleLM"
            }));

            app.MapGet("/api/info", () => Results.Ok(new
            {
                service = "KaggleLM Backend",
                status = "running",
                endpoints = new[]
                {
                    "GET  /health",
                    "GET  /api/config",
                    "POST /api/config",
                    "POST /api/deploy",
                    "GET  /api/status",
                    "POST /api/stop",
                    "POST /api/workspace/browse",
                    "POST /api/workspace/open",
                    "GET  /api/workspace/tree",
                    "GET  /api/workspace/file?path=...",
                    "POST /api/workspace/file",
                    "POST /api/terminal/run",
                    "POST /api/video/generate",
                    "POST /api/video/generate-modal",
                    "GET  /api/video/status/{jobId}",
                    "GET  /api/video/download/{jobId}",
                    "GET  /v1/models",
                    "POST /v1/chat/completions"
                }
            }));

            // Only serve JSON info on "/" when no bundled React UI is present in wwwroot/.
            if (!hasBundledUi)
            {
                app.MapGet("/", () => Results.Ok(new
                {
                    service = "KaggleLM Backend",
                    status = "running",
                    ui = "Not bundled in wwwroot/. Run Vite dev server at http://localhost:5173 or launch KaggleLM.exe."
                }));
            }

            // -----------------------------------------------------------------------
            // Configuration Endpoints
            // -----------------------------------------------------------------------
            app.MapGet("/api/config", async (ConfigService configService, CancellationToken ct) =>
            {
                var masked = await configService.GetMaskedAsync(ct);
                return Results.Ok(masked);
            });

            app.MapPost("/api/config", async (
                ConfigUpdateRequest request,
                ConfigService configService,
                CancellationToken ct) =>
            {
                var updated = await configService.UpdateAsync(request, ct);
                return Results.Ok(updated);
            });

            // -----------------------------------------------------------------------
            // Kaggle Lifecycle Endpoints
            // -----------------------------------------------------------------------
            app.MapPost("/api/deploy", async (
                DeployRequest request,
                DeployService deployService,
                CancellationToken ct) =>
            {
                var (_, statusCode, payload) = await deployService.DeployAsync(request, ct);
                return Results.Json(payload, statusCode: statusCode);
            });

            app.MapGet("/api/status", async (DeployService deployService, CancellationToken ct) =>
            {
                var status = await deployService.GetStatusAsync(ct);
                return Results.Ok(status);
            });

            app.MapPost("/api/stop", async (DeployService deployService, CancellationToken ct) =>
            {
                var (_, statusCode, payload) = await deployService.StopAsync(ct);
                return Results.Json(payload, statusCode: statusCode);
            });

            // -----------------------------------------------------------------------
            // Local Workspace & Terminal Endpoints (Sandboxed to active projectRoot)
            // -----------------------------------------------------------------------
            app.MapPost("/api/workspace/browse", async (
                TerminalService terminalService,
                CancellationToken ct) =>
            {
                var selectedPath = options?.NativeFolderPicker is not null
                    ? await options.NativeFolderPicker(ct)
                    : await terminalService.BrowseFolderFallbackAsync(ct);

                return Results.Ok(new
                {
                    path = selectedPath,
                    cancelled = string.IsNullOrWhiteSpace(selectedPath)
                });
            });

            app.MapPost("/api/workspace/open", async (
                WorkspaceOpenRequest request,
                WorkspaceService workspaceService,
                CancellationToken ct) =>
            {
                try
                {
                    var result = await workspaceService.OpenAsync(request.Path, ct);
                    return Results.Ok(result);
                }
                catch (ArgumentException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
                catch (DirectoryNotFoundException ex)
                {
                    return Results.NotFound(new { message = ex.Message });
                }
            });

            app.MapGet("/api/workspace/tree", async (
                WorkspaceService workspaceService,
                CancellationToken ct) =>
            {
                try
                {
                    var tree = await workspaceService.GetTreeAsync(ct);
                    return Results.Ok(tree);
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
            });

            app.MapGet("/api/workspace/file", async (
                string? path,
                WorkspaceService workspaceService,
                CancellationToken ct) =>
            {
                if (string.IsNullOrWhiteSpace(path))
                {
                    return Results.BadRequest(new { message = "`path` query parameter is required." });
                }

                try
                {
                    var file = await workspaceService.ReadFileAsync(path, ct);
                    return Results.Ok(file);
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { message = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
                }
                catch (FileNotFoundException ex)
                {
                    return Results.NotFound(new { message = ex.Message });
                }
                catch (ArgumentException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
            });

            app.MapPost("/api/workspace/file", async (
                WorkspaceWriteRequest request,
                WorkspaceService workspaceService,
                CancellationToken ct) =>
            {
                try
                {
                    var result = await workspaceService.WriteFileAsync(request.Path, request.Content, ct);
                    return Results.Ok(result);
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { message = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
                }
                catch (ArgumentException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
            });

            app.MapPost("/api/terminal/run", async (
                TerminalRunRequest request,
                TerminalService terminalService,
                CancellationToken ct) =>
            {
                try
                {
                    var result = await terminalService.RunAsync(request, ct);
                    return Results.Ok(result);
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { message = ex.Message }, statusCode: StatusCodes.Status403Forbidden);
                }
                catch (DirectoryNotFoundException ex)
                {
                    return Results.NotFound(new { message = ex.Message });
                }
                catch (ArgumentException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new { message = ex.Message });
                }
            });

            // -----------------------------------------------------------------------
            // Wan 2.2 Video Studio Proxy Endpoints
            // -----------------------------------------------------------------------
            app.MapPost("/api/video/generate", async (
                HttpContext context,
                string? provider,
                VideoProxyService videoProxy,
                CancellationToken ct) =>
            {
                return await videoProxy.GenerateAsync(context, provider, ct);
            });

            app.MapPost("/api/video/generate-modal", async (
                HttpContext context,
                bool? saveToWorkspace,
                VideoProxyService videoProxy,
                CancellationToken ct) =>
            {
                await videoProxy.GenerateModalAsync(context, saveToWorkspace == true, ct);
            });

            app.MapPost("/api/video/save-clip", async (
                HttpContext context,
                string? filename,
                VideoProxyService videoProxy,
                CancellationToken ct) =>
            {
                await videoProxy.SaveClipBytesAsync(context, filename, ct);
            });

            app.MapGet("/api/video/status/{jobId}", async (
                string jobId,
                string? provider,
                VideoProxyService videoProxy,
                CancellationToken ct) =>
            {
                return await videoProxy.GetStatusAsync(jobId, provider, ct);
            });

            app.MapGet("/api/video/download/{jobId}", async (
                HttpContext context,
                string jobId,
                bool? saveToWorkspace,
                string? provider,
                VideoProxyService videoProxy,
                CancellationToken ct) =>
            {
                await videoProxy.DownloadAsync(context, jobId, saveToWorkspace == true, provider, ct);
            });

            // -----------------------------------------------------------------------
            // OpenAI-Compatible Reverse Proxy Endpoints (SSE streaming + non-streaming)
            // -----------------------------------------------------------------------
            app.MapGet("/v1/models", async (HttpContext context, ProxyService proxyService) =>
            {
                await proxyService.ProxyOpenAiAsync(context, "/v1/models");
            });

            app.MapPost("/v1/chat/completions", async (HttpContext context, ProxyService proxyService) =>
            {
                await proxyService.ProxyOpenAiAsync(context, "/v1/chat/completions");
            });

            if (hasBundledUi)
            {
                app.MapFallbackToFile("index.html");
            }

            return app;
        }
    }
}
