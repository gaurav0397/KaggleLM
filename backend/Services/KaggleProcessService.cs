using System.ComponentModel;
using System.Diagnostics;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

public sealed class KaggleProcessService
{
    private readonly ILogger<KaggleProcessService> _logger;

    public KaggleProcessService(ILogger<KaggleProcessService> logger)
    {
        _logger = logger;
    }

    public Task<ProcessResult> PushKernelAsync(
        string bundleDirectory,
        AppConfig config,
        CancellationToken ct = default) =>
        RunKaggleAsync(["kernels", "push", "-p", bundleDirectory], config, TimeSpan.FromMinutes(2), ct);

    public Task<ProcessResult> GetKernelStatusAsync(
        string kernelId,
        AppConfig config,
        CancellationToken ct = default) =>
        RunKaggleAsync(["kernels", "status", kernelId], config, TimeSpan.FromSeconds(30), ct);

    private async Task<ProcessResult> RunKaggleAsync(
    string[] args,
    AppConfig config,
    TimeSpan timeout,
    CancellationToken ct)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = "python",
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };

        // Invoke Kaggle via `python -m kaggle`, then append the caller's args
        startInfo.ArgumentList.Add("-m");
        startInfo.ArgumentList.Add("kaggle");

        foreach (var arg in args)
        {
            startInfo.ArgumentList.Add(arg);
        }

        // Pass Kaggle credentials per-process without overwriting ~/.kaggle/*.
        // Modern Kaggle API tokens start with "KGAT_" and must be passed via
        // KAGGLE_API_TOKEN; legacy kaggle.json keys use KAGGLE_USERNAME + KAGGLE_KEY.
        var trimmedKey = config.KaggleApiKey?.Trim();
        if (!string.IsNullOrWhiteSpace(trimmedKey))
        {
            if (trimmedKey.StartsWith("KGAT_", StringComparison.OrdinalIgnoreCase))
            {
                startInfo.Environment.Remove("KAGGLE_KEY");
                startInfo.Environment["KAGGLE_API_TOKEN"] = trimmedKey;
                _logger.LogInformation("Invoking Kaggle CLI ({Args}) with KAGGLE_API_TOKEN.", string.Join(' ', args));
            }
            else
            {
                startInfo.Environment.Remove("KAGGLE_API_TOKEN");
                startInfo.Environment["KAGGLE_KEY"] = trimmedKey;
                _logger.LogInformation("Invoking Kaggle CLI ({Args}) with legacy KAGGLE_KEY.", string.Join(' ', args));
            }
        }

        if (!string.IsNullOrWhiteSpace(config.KaggleUsername))
        {
            startInfo.Environment["KAGGLE_USERNAME"] = config.KaggleUsername.Trim();
        }

        using var process = new Process { StartInfo = startInfo };

        try
        {
            if (!process.Start())
            {
                return new ProcessResult(
                    Started: false,
                    ExitCode: -1,
                    StdOut: string.Empty,
                    StdErr: "Failed to start the `python -m kaggle` CLI process."
                );
            }
        }
        catch (Win32Exception ex)
        {
            _logger.LogWarning(ex, "Python executable not found on PATH.");
            return new ProcessResult(
                Started: false,
                ExitCode: -1,
                StdOut: string.Empty,
                StdErr: "Python was not found on PATH. Verify `python -m kaggle --version` works in PowerShell."
            );
        }

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(timeout);

        try
        {
            var stdOutTask = process.StandardOutput.ReadToEndAsync(timeoutCts.Token);
            var stdErrTask = process.StandardError.ReadToEndAsync(timeoutCts.Token);
            await process.WaitForExitAsync(timeoutCts.Token);

            var stdOut = await stdOutTask;
            var stdErr = await stdErrTask;
            return new ProcessResult(Started: true, ExitCode: process.ExitCode, StdOut: stdOut, StdErr: stdErr);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            TryKill(process);
            return new ProcessResult(
                Started: true,
                ExitCode: -1,
                StdOut: string.Empty,
                StdErr: $"The `python -m kaggle` CLI command timed out after {timeout.TotalSeconds:0}s."
            );
        }
    }

    private static void TryKill(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }
        }
        catch
        {
            // Best-effort cleanup on timeout.
        }
    }
}
