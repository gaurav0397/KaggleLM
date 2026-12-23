using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using KaggleLM.Api;
using Microsoft.AspNetCore.Builder;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace KaggleLM.Desktop;

public partial class MainWindow : Window
{
    private const int PreferredPort = 5000;
    private const int DwmUseImmersiveDarkMode = 20;
    private const int DwmUseImmersiveDarkModeLegacy = 19;
    private const int DwmCaptionColor = 35;

    private readonly CancellationTokenSource _lifetimeCts = new();
    private WebApplication? _webApp;
    private bool _isClosing;

    public MainWindow()
    {
        InitializeComponent();
        SourceInitialized += (_, _) => ApplyDarkTitleBar();
        Loaded += OnWindowLoaded;
    }

    private async void OnWindowLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            var baseDir = AppContext.BaseDirectory;
            var webRootPath = ResolveWebRootPath(baseDir);
            var port = SelectAvailablePort(PreferredPort);
            var serverUrl = $"http://127.0.0.1:{port}";

            StatusText.Text = $"Starting embedded server on {serverUrl}…";

            _webApp = KaggleLmHost.CreateWebApplication(
                args: [],
                options: new KaggleLmHostOptions
                {
                    Urls = serverUrl,
                    ContentRootPath = baseDir,
                    WebRootPath = webRootPath,
                    NativeFolderPicker = PickFolderNativeAsync
                });

            await _webApp.StartAsync(_lifetimeCts.Token);

            var ready = await WaitForServerHealthAsync($"{serverUrl}/health", TimeSpan.FromSeconds(15), _lifetimeCts.Token);
            if (!ready)
            {
                throw new TimeoutException($"Embedded backend did not respond on {serverUrl}/health within 15 seconds.");
            }

            if (_isClosing) return;

            StatusText.Text = "Loading workspace UI…";

            var userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "KaggleLM",
                "WebView2");
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(userDataFolder: userDataDir);
            await Browser.EnsureCoreWebView2Async(env);

            Browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            Browser.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;

            Browser.NavigationCompleted += (_, navArgs) =>
            {
                if (navArgs.IsSuccess)
                {
                    Browser.Visibility = Visibility.Visible;
                    LoadingOverlay.Visibility = Visibility.Collapsed;
                }
                else
                {
                    ShowError(
                        "Failed to load embedded UI.",
                        $"WebView2 navigation error: {navArgs.WebErrorStatus} ({serverUrl})");
                }
            };

            Browser.CoreWebView2.Navigate(serverUrl);
        }
        catch (OperationCanceledException)
        {
            // Window closed during startup.
        }
        catch (Exception ex)
        {
            ShowError("KaggleLM failed to start.", ex.ToString());
        }
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        _isClosing = true;
        base.OnClosing(e);

        try
        {
            _lifetimeCts.Cancel();

            if (_webApp is not null)
            {
                using var stopCts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
                Task.Run(async () =>
                {
                    try
                    {
                        await _webApp.StopAsync(stopCts.Token);
                    }
                    catch
                    {
                        // Best-effort graceful stop.
                    }
                    finally
                    {
                        await _webApp.DisposeAsync();
                    }
                }).Wait(TimeSpan.FromSeconds(5));
            }
        }
        catch
        {
            // Suppress shutdown exceptions during window close.
        }
        finally
        {
            _lifetimeCts.Dispose();
        }
    }

    private Task<string?> PickFolderNativeAsync(CancellationToken ct)
    {
        if (ct.IsCancellationRequested || _isClosing)
        {
            return Task.FromResult<string?>(null);
        }

        return Dispatcher.InvokeAsync(() =>
        {
            var dialog = new OpenFolderDialog
            {
                Title = "Select Project Folder",
                Multiselect = false
            };

            return dialog.ShowDialog(this) == true ? dialog.FolderName : null;
        }).Task;
    }

    private static string ResolveWebRootPath(string baseDir)
    {
        var bundled = Path.Combine(baseDir, "wwwroot");
        if (Directory.Exists(bundled) && File.Exists(Path.Combine(bundled, "index.html")))
        {
            return bundled;
        }

        // Dev fallback when running from desktop/bin/Debug/net10.0-windows
        var projectWwwRoot = Path.GetFullPath(Path.Combine(baseDir, "..", "..", "..", "wwwroot"));
        if (Directory.Exists(projectWwwRoot) && File.Exists(Path.Combine(projectWwwRoot, "index.html")))
        {
            return projectWwwRoot;
        }

        return bundled;
    }

    private static int SelectAvailablePort(int preferredPort)
    {
        if (IsLoopbackPortAvailable(preferredPort))
        {
            return preferredPort;
        }

        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private static bool IsLoopbackPortAvailable(int port)
    {
        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }

    private static async Task<bool> WaitForServerHealthAsync(
        string healthUrl,
        TimeSpan timeout,
        CancellationToken ct)
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(1) };
        var deadline = DateTimeOffset.UtcNow + timeout;

        while (DateTimeOffset.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            try
            {
                using var response = await client.GetAsync(healthUrl, ct);
                if (response.IsSuccessStatusCode)
                {
                    return true;
                }
            }
            catch
            {
                // Server still binding.
            }

            await Task.Delay(150, ct);
        }

        return false;
    }

    private void ShowError(string headline, string details)
    {
        LoadingBar.Visibility = Visibility.Collapsed;
        StatusText.Text = headline;
        StatusText.Foreground = System.Windows.Media.Brushes.IndianRed;
        ErrorDetails.Text = details;
        ErrorDetails.Visibility = Visibility.Visible;
    }

    private void ApplyDarkTitleBar()
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;

            var enabled = 1;
            if (DwmSetWindowAttribute(hwnd, DwmUseImmersiveDarkMode, ref enabled, sizeof(int)) != 0)
            {
                DwmSetWindowAttribute(hwnd, DwmUseImmersiveDarkModeLegacy, ref enabled, sizeof(int));
            }

            // #0b0d12 in Windows COLORREF BGR format (0x00BBGGRR)
            var captionColorBgr = 0x00120D0B;
            DwmSetWindowAttribute(hwnd, DwmCaptionColor, ref captionColorBgr, sizeof(int));
        }
        catch
        {
            // Non-critical on older Windows builds.
        }
    }

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(
        IntPtr hwnd,
        int attr,
        ref int attrValue,
        int attrSize);
}
