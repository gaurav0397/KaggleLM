$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$FrontendDir = Join-Path $RepoRoot "frontend"
$FrontendDist = Join-Path $FrontendDir "dist"
$DesktopDir = Join-Path $RepoRoot "desktop"
$DesktopWwwRoot = Join-Path $DesktopDir "wwwroot"
$DesktopCsproj = Join-Path $DesktopDir "KaggleLM.Desktop.csproj"
$PublishDir = Join-Path $DesktopDir "publish\win-x64"
$WorkerSource = Join-Path $RepoRoot "worker\server_template.py"

Write-Host "==> 1/4 Building React frontend (npm.cmd run build)..." -ForegroundColor Cyan
Push-Location $FrontendDir
try {
    if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
        npm.cmd install --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
    }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
}
finally {
    Pop-Location
}

Write-Host "==> 2/4 Copying frontend/dist into desktop/wwwroot..." -ForegroundColor Cyan
if (Test-Path $DesktopWwwRoot) {
    Remove-Item -Path $DesktopWwwRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $DesktopWwwRoot -Force | Out-Null
Copy-Item -Path (Join-Path $FrontendDist "*") -Destination $DesktopWwwRoot -Recurse -Force

Write-Host "==> 3/4 Publishing KaggleLM.Desktop (win-x64, framework-dependent)..." -ForegroundColor Cyan
dotnet publish $DesktopCsproj `
    -c Release `
    -r win-x64 `
    --self-contained false `
    -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed." }

Write-Host "==> 4/4 Copying worker templates alongside KaggleLM.exe..." -ForegroundColor Cyan
$PublishedWorkerDir = Join-Path $PublishDir "worker"
New-Item -ItemType Directory -Path $PublishedWorkerDir -Force | Out-Null
Copy-Item -Path $WorkerSource -Destination (Join-Path $PublishedWorkerDir "server_template.py") -Force
Copy-Item -Path (Join-Path $RepoRoot "worker\video_worker_template.py") -Destination (Join-Path $PublishedWorkerDir "video_worker_template.py") -Force

$ExePath = Join-Path $PublishDir "KaggleLM.exe"
if (-not (Test-Path $ExePath)) {
    throw "Expected executable not found at $ExePath"
}

Write-Host ""
Write-Host "Build complete! Pin or run:" -ForegroundColor Green
Write-Host "  $ExePath" -ForegroundColor Yellow
Write-Host ""
Write-Host "Tip: To carry over your existing settings, copy backend\config.json to:" -ForegroundColor DarkGray
Write-Host "  $(Join-Path $PublishDir 'config.json')" -ForegroundColor DarkGray
