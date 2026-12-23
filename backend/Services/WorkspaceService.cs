using System.Text;
using KaggleLM.Api.Models;

namespace KaggleLM.Api.Services;

/// <summary>
/// Sandboxed local filesystem service scoped strictly to the active projectRoot.
/// Every requested path is normalized via Path.GetFullPath() and verified to remain
/// inside projectRoot so path traversal (e.g. "../") is rejected.
/// </summary>
public sealed class WorkspaceService
{
    private const int MaxTreeEntries = 5000;
    private const long MaxFileSizeBytes = 2 * 1024 * 1024; // 2 MB

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);

    private static readonly HashSet<string> IgnoredDirectories = new(StringComparer.OrdinalIgnoreCase)
    {
        "node_modules",
        ".git",
        "bin",
        "obj",
        "dist",
        ".vs",
        "__pycache__",
        ".venv"
    };

    private static readonly StringComparison PathComparison = OperatingSystem.IsWindows()
        ? StringComparison.OrdinalIgnoreCase
        : StringComparison.Ordinal;

    private readonly ConfigService _configService;
    private readonly ILogger<WorkspaceService> _logger;
    private readonly object _rootLock = new();
    private string? _activeRoot;
    private bool _rootLoaded;

    public WorkspaceService(ConfigService configService, ILogger<WorkspaceService> logger)
    {
        _configService = configService;
        _logger = logger;
    }

    public async Task<string> GetActiveRootAsync(CancellationToken ct = default)
    {
        lock (_rootLock)
        {
            if (_rootLoaded)
            {
                return _activeRoot ?? string.Empty;
            }
        }

        var config = await _configService.GetAsync(ct);
        var loadedRoot = string.Empty;
        if (!string.IsNullOrWhiteSpace(config.ProjectRoot))
        {
            try
            {
                var candidate = Path.GetFullPath(config.ProjectRoot);
                if (Directory.Exists(candidate))
                {
                    loadedRoot = TrimTrailingSeparators(candidate);
                }
            }
            catch
            {
                loadedRoot = string.Empty;
            }
        }

        lock (_rootLock)
        {
            _activeRoot = loadedRoot;
            _rootLoaded = true;
            return _activeRoot;
        }
    }

    public async Task<WorkspaceOpenResponse> OpenAsync(string rawPath, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(rawPath))
        {
            throw new ArgumentException("`path` is required.");
        }

        var trimmed = rawPath.Trim().Trim('"');
        if (trimmed.Contains('\0'))
        {
            throw new ArgumentException("Invalid path characters.");
        }

        string normalized;
        try
        {
            normalized = TrimTrailingSeparators(Path.GetFullPath(trimmed));
        }
        catch (Exception ex)
        {
            throw new ArgumentException($"Invalid directory path: {ex.Message}");
        }

        if (!Directory.Exists(normalized))
        {
            throw new DirectoryNotFoundException($"Directory not found: {normalized}");
        }

        lock (_rootLock)
        {
            _activeRoot = normalized;
            _rootLoaded = true;
        }

        await _configService.MutateAsync(c => c.ProjectRoot = normalized, ct);
        _logger.LogInformation("Opened workspace root: {Root}", normalized);

        return new WorkspaceOpenResponse(
            ProjectRoot: normalized,
            Name: GetDirectoryDisplayName(normalized),
            EntryCount: CountTopLevelEntries(normalized)
        );
    }

    public async Task<WorkspaceTreeResponse> GetTreeAsync(CancellationToken ct = default)
    {
        var root = await RequireActiveRootAsync(ct);
        var counter = 0;
        var truncated = false;
        var nodes = BuildTreeRecursive(root, root, ref counter, ref truncated, ct);

        return new WorkspaceTreeResponse(
            ProjectRoot: root,
            Name: GetDirectoryDisplayName(root),
            Tree: nodes,
            Truncated: truncated
        );
    }

    public async Task<WorkspaceFileResponse> ReadFileAsync(string relativeOrSubPath, CancellationToken ct = default)
    {
        var root = await RequireActiveRootAsync(ct);
        var (fullPath, relativePath) = ResolveSafePath(root, relativeOrSubPath);

        if (!File.Exists(fullPath))
        {
            throw new FileNotFoundException($"File not found: {relativePath}");
        }

        var info = new FileInfo(fullPath);
        if (info.Length > MaxFileSizeBytes)
        {
            throw new InvalidOperationException(
                $"File '{relativePath}' exceeds the {MaxFileSizeBytes / (1024 * 1024)} MB limit ({info.Length:N0} bytes)."
            );
        }

        var content = await File.ReadAllTextAsync(fullPath, Utf8NoBom, ct);
        return new WorkspaceFileResponse(
            Path: relativePath,
            FullPath: fullPath,
            Content: content,
            SizeBytes: info.Length
        );
    }

    public async Task<WorkspaceWriteResponse> WriteFileAsync(
        string relativeOrSubPath,
        string content,
        CancellationToken ct = default)
    {
        var root = await RequireActiveRootAsync(ct);
        var (fullPath, relativePath) = ResolveSafePath(root, relativeOrSubPath);

        if (Directory.Exists(fullPath))
        {
            throw new InvalidOperationException($"Path '{relativePath}' is a directory, not a file.");
        }

        var existed = File.Exists(fullPath);
        var oldContent = string.Empty;
        if (existed)
        {
            var existingInfo = new FileInfo(fullPath);
            if (existingInfo.Length <= MaxFileSizeBytes)
            {
                oldContent = await File.ReadAllTextAsync(fullPath, Utf8NoBom, ct);
            }
        }

        var parentDir = Path.GetDirectoryName(fullPath);
        if (!string.IsNullOrEmpty(parentDir))
        {
            ValidateInsideRoot(root, parentDir);
            Directory.CreateDirectory(parentDir);
        }

        var newContent = content ?? string.Empty;
        await File.WriteAllTextAsync(fullPath, newContent, Utf8NoBom, ct);
        var updatedInfo = new FileInfo(fullPath);

        _logger.LogInformation(
            "{Action} workspace file: {Path} ({Bytes} bytes)",
            existed ? "Updated" : "Created",
            relativePath,
            updatedInfo.Length);

        return new WorkspaceWriteResponse(
            Path: relativePath,
            Created: !existed,
            OldContent: oldContent,
            NewContent: newContent,
            SizeBytes: updatedInfo.Length
        );
    }

    public async Task<string> ResolveSafeDirectoryAsync(string? optionalCwd, CancellationToken ct = default)
    {
        var root = await RequireActiveRootAsync(ct);
        if (string.IsNullOrWhiteSpace(optionalCwd))
        {
            return root;
        }

        var (fullPath, relativePath) = ResolveSafePath(root, optionalCwd);
        if (!Directory.Exists(fullPath))
        {
            throw new DirectoryNotFoundException($"Working directory not found: {relativePath}");
        }

        return fullPath;
    }

    public async Task<string> RequireActiveRootAsync(CancellationToken ct = default)
    {
        var root = await GetActiveRootAsync(ct);
        if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root))
        {
            throw new InvalidOperationException("No project folder is open. Open a folder first.");
        }

        return root;
    }

    private static (string FullPath, string RelativePath) ResolveSafePath(string root, string rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath))
        {
            throw new ArgumentException("`path` is required.");
        }

        var cleaned = rawPath.Trim();
        if (cleaned.Contains('\0'))
        {
            throw new ArgumentException("Path contains invalid null characters.");
        }

        var normalizedInput = cleaned.Replace('/', Path.DirectorySeparatorChar);
        var combined = Path.IsPathRooted(normalizedInput)
            ? normalizedInput
            : Path.Combine(root, normalizedInput);

        var fullPath = Path.GetFullPath(combined);
        ValidateInsideRoot(root, fullPath);

        try
        {
            if (File.Exists(fullPath))
            {
                var target = new FileInfo(fullPath).ResolveLinkTarget(returnFinalTarget: true);
                if (target is not null)
                {
                    ValidateInsideRoot(root, target.FullName);
                }
            }
            else if (Directory.Exists(fullPath))
            {
                var target = new DirectoryInfo(fullPath).ResolveLinkTarget(returnFinalTarget: true);
                if (target is not null)
                {
                    ValidateInsideRoot(root, target.FullName);
                }
            }
        }
        catch (UnauthorizedAccessException)
        {
            throw;
        }
        catch
        {
            // Ignore link inspection errors on special paths.
        }

        return (fullPath, ToRelativeUnixPath(root, fullPath));
    }

    private static void ValidateInsideRoot(string root, string candidateFullPath)
    {
        var normalizedRoot = TrimTrailingSeparators(Path.GetFullPath(root));
        var normalizedCandidate = TrimTrailingSeparators(Path.GetFullPath(candidateFullPath));
        var rootWithSeparator = normalizedRoot + Path.DirectorySeparatorChar;

        var isRoot = string.Equals(normalizedCandidate, normalizedRoot, PathComparison);
        var isChild = normalizedCandidate.StartsWith(rootWithSeparator, PathComparison);

        if (!isRoot && !isChild)
        {
            throw new UnauthorizedAccessException(
                "Access denied: requested path escapes the active workspace root."
            );
        }
    }

    private List<WorkspaceNode> BuildTreeRecursive(
        string root,
        string directory,
        ref int counter,
        ref bool truncated,
        CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var result = new List<WorkspaceNode>();

        IEnumerable<string> subDirs;
        IEnumerable<string> files;
        try
        {
            subDirs = Directory.EnumerateDirectories(directory)
                .OrderBy(Path.GetFileName, StringComparer.OrdinalIgnoreCase);
            files = Directory.EnumerateFiles(directory)
                .OrderBy(Path.GetFileName, StringComparer.OrdinalIgnoreCase);
        }
        catch
        {
            return result;
        }

        foreach (var dir in subDirs)
        {
            if (counter >= MaxTreeEntries)
            {
                truncated = true;
                return result;
            }

            var name = Path.GetFileName(dir);
            if (IgnoredDirectories.Contains(name))
            {
                continue;
            }

            counter++;
            var children = BuildTreeRecursive(root, dir, ref counter, ref truncated, ct);
            result.Add(new WorkspaceNode(
                Name: name,
                Path: ToRelativeUnixPath(root, dir),
                Type: "folder",
                SizeBytes: null,
                Children: children
            ));
        }

        foreach (var file in files)
        {
            if (counter >= MaxTreeEntries)
            {
                truncated = true;
                return result;
            }

            counter++;
            long size = 0;
            try
            {
                size = new FileInfo(file).Length;
            }
            catch
            {
                // Keep 0 if inaccessible.
            }

            result.Add(new WorkspaceNode(
                Name: Path.GetFileName(file),
                Path: ToRelativeUnixPath(root, file),
                Type: "file",
                SizeBytes: size,
                Children: null
            ));
        }

        return result;
    }

    private static int CountTopLevelEntries(string root)
    {
        try
        {
            return Directory.EnumerateFileSystemEntries(root)
                .Count(entry => !IgnoredDirectories.Contains(Path.GetFileName(entry)));
        }
        catch
        {
            return 0;
        }
    }

    private static string GetDirectoryDisplayName(string path)
    {
        var name = Path.GetFileName(path);
        return string.IsNullOrEmpty(name) ? path : name;
    }

    private static string ToRelativeUnixPath(string root, string fullPath) =>
        Path.GetRelativePath(root, fullPath).Replace('\\', '/');

    private static string TrimTrailingSeparators(string path)
    {
        var root = Path.GetPathRoot(path);
        var trimmed = path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (string.IsNullOrEmpty(trimmed) || (root is not null && trimmed.Length < root.Length))
        {
            return root ?? path;
        }

        return trimmed;
    }
}
