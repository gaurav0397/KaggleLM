using System.ComponentModel;
using System.Diagnostics;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

/// <summary>
/// Executes PowerShell commands scoped strictly to the active workspace root directory,
/// and provides a native folder-picker fallback when running outside the WPF desktop shell.
/// </summary>
public sealed class TerminalService
{
    private const int DefaultTimeoutSeconds = 60;
    private const int MaxTimeoutSeconds = 300;
    private const int MaxOutputChars = 250_000;

    private readonly WorkspaceService _workspaceService;
    private readonly ILogger<TerminalService> _logger;
    private readonly Lazy<string> _shellExecutable;

    public TerminalService(WorkspaceService workspaceService, ILogger<TerminalService> logger)
    {
        _workspaceService = workspaceService;
        _logger = logger;
        _shellExecutable = new Lazy<string>(DetectPowerShellExecutable);
    }

    public async Task<TerminalRunResponse> RunAsync(TerminalRunRequest request, CancellationToken ct = default)
    {
        var command = request.Command?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(command))
        {
            throw new ArgumentException("`command` is required.");
        }

        var workingDirectory = await _workspaceService.ResolveSafeDirectoryAsync(request.Cwd, ct);
        var timeoutSeconds = Math.Clamp(request.TimeoutSeconds ?? DefaultTimeoutSeconds, 1, MaxTimeoutSeconds);
        var shell = _shellExecutable.Value;

        var startInfo = new ProcessStartInfo
        {
            FileName = shell,
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };

        startInfo.ArgumentList.Add("-NoProfile");
        startInfo.ArgumentList.Add("-NonInteractive");
        startInfo.ArgumentList.Add("-ExecutionPolicy");
        startInfo.ArgumentList.Add("Bypass");
        startInfo.ArgumentList.Add("-Command");
        startInfo.ArgumentList.Add(command);

        _logger.LogInformation("Running command in {Cwd} via {Shell}: {Command}",
            workingDirectory, shell, command);

        var stopwatch = Stopwatch.StartNew();
        using var process = new Process { StartInfo = startInfo };

        try
        {
            if (!process.Start())
            {
                return new TerminalRunResponse(
                    Command: command,
                    Cwd: workingDirectory,
                    ExitCode: -1,
                    StdOut: string.Empty,
                    StdErr: $"Failed to start {shell}.",
                    DurationMs: stopwatch.ElapsedMilliseconds,
                    TimedOut: false,
                    Shell: Path.GetFileName(shell)
                );
            }
        }
        catch (Win32Exception ex)
        {
            return new TerminalRunResponse(
                Command: command,
                Cwd: workingDirectory,
                ExitCode: -1,
                StdOut: string.Empty,
                StdErr: $"Could not launch {shell}: {ex.Message}",
                DurationMs: stopwatch.ElapsedMilliseconds,
                TimedOut: false,
                Shell: Path.GetFileName(shell)
            );
        }

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));

        var stdOutTask = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        var stdErrTask = process.StandardError.ReadToEndAsync(CancellationToken.None);

        var timedOut = false;
        try
        {
            await process.WaitForExitAsync(timeoutCts.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            timedOut = true;
            TryKillTree(process);
        }
        catch (OperationCanceledException)
        {
            TryKillTree(process);
            throw;
        }

        string stdOut = string.Empty;
        string stdErr = string.Empty;
        try
        {
            await Task.WhenAll(stdOutTask, stdErrTask).WaitAsync(TimeSpan.FromSeconds(3), CancellationToken.None);
            stdOut = await stdOutTask;
            stdErr = await stdErrTask;
        }
        catch
        {
            if (stdOutTask.IsCompletedSuccessfully) stdOut = stdOutTask.Result;
            if (stdErrTask.IsCompletedSuccessfully) stdErr = stdErrTask.Result;
        }

        stopwatch.Stop();

        if (timedOut)
        {
            var note = $"Command timed out after {timeoutSeconds}s and was terminated.";
            stdErr = string.IsNullOrWhiteSpace(stdErr) ? note : $"{stdErr.TrimEnd()}{Environment.NewLine}{note}";
        }

        return new TerminalRunResponse(
            Command: command,
            Cwd: workingDirectory,
            ExitCode: timedOut ? -1 : process.ExitCode,
            StdOut: Truncate(stdOut),
            StdErr: Truncate(stdErr),
            DurationMs: stopwatch.ElapsedMilliseconds,
            TimedOut: timedOut,
            Shell: Path.GetFileName(shell)
        );
    }

    /// <summary>
    /// Fallback Windows folder picker invoked when POST /api/workspace/browse runs
    /// under standalone `dotnet run` (without the WPF OpenFolderDialog host hook).
    /// </summary>
    public async Task<string?> BrowseFolderFallbackAsync(CancellationToken ct = default)
    {
        if (!OperatingSystem.IsWindows())
        {
            return null;
        }

        const string script =
            "Add-Type -AssemblyName System.Windows.Forms; " +
            "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; " +
            "$dlg.Description = 'Select Project Folder'; " +
            "$dlg.UseDescriptionForTitle = $true; " +
            "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }";

        var startInfo = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        startInfo.ArgumentList.Add("-NoProfile");
        startInfo.ArgumentList.Add("-STA");
        startInfo.ArgumentList.Add("-ExecutionPolicy");
        startInfo.ArgumentList.Add("Bypass");
        startInfo.ArgumentList.Add("-Command");
        startInfo.ArgumentList.Add(script);

        using var process = new Process { StartInfo = startInfo };
        try
        {
            if (!process.Start())
            {
                return null;
            }

            var output = await process.StandardOutput.ReadToEndAsync(ct);
            await process.WaitForExitAsync(ct);
            var selected = output.Trim();
            return string.IsNullOrWhiteSpace(selected) ? null : selected;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "PowerShell folder picker fallback failed.");
            return null;
        }
    }

    private static string DetectPowerShellExecutable()
    {
        if (OperatingSystem.IsWindows())
        {
            if (ExistsOnPath("pwsh.exe") || ExistsOnPath("pwsh"))
            {
                return "pwsh";
            }

            return "powershell.exe";
        }

        return "pwsh";
    }

    private static bool ExistsOnPath(string fileName)
    {
        var pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrWhiteSpace(pathEnv))
        {
            return false;
        }

        foreach (var dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                if (File.Exists(Path.Combine(dir.Trim(), fileName)))
                {
                    return true;
                }
            }
            catch
            {
                // Skip invalid PATH entries.
            }
        }

        return false;
    }

    private static void TryKillTree(Process process)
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
            // Best-effort cleanup.
        }
    }

    private static string Truncate(string output) =>
        output.Length <= MaxOutputChars
            ? output
            : output[..MaxOutputChars] + $"{Environment.NewLine}... [output truncated at {MaxOutputChars:N0} chars]";
}
