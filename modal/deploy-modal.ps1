$ErrorActionPreference = "Stop"

# Avoid Windows cp1252 charmap errors during Modal deploy output
$env:PYTHONIOENCODING = "utf-8"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$ModalFile = Join-Path $ScriptDir "modal_wan22.py"

# Resolve Modal CLI: prefer `modal` on PATH, fall back to `python -m modal`.
$UsePythonModule = $false
if (Get-Command modal -ErrorAction SilentlyContinue) {
    $UsePythonModule = $false
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    & python -m modal --version *> $null
    if ($LASTEXITCODE -eq 0) {
        $UsePythonModule = $true
    } else {
        Write-Host "Modal is not installed in this Python environment." -ForegroundColor Red
        Write-Host "Run these two commands first:" -ForegroundColor Yellow
        Write-Host "  python -m pip install -r `"$ScriptDir\requirements.txt`"" -ForegroundColor White
        Write-Host "  python -m modal setup" -ForegroundColor White
        exit 1
    }
} else {
    Write-Host "Neither 'modal' nor 'python' was found on PATH." -ForegroundColor Red
    exit 1
}

function Invoke-Modal {
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$ArgsList)
    if ($UsePythonModule) {
        & python -m modal @ArgsList
    } else {
        & modal @ArgsList
    }
}

Write-Host "==> Checking Modal authentication..." -ForegroundColor Cyan
Invoke-Modal token info
if ($LASTEXITCODE -ne 0) {
    throw "Modal authentication check failed. Run 'python -m modal setup' first."
}

Write-Host "==> Deploying Wan 2.2 TI2V-5B worker to Modal..." -ForegroundColor Cyan
Push-Location $RepoRoot
try {
    Invoke-Modal deploy $ModalFile 2>&1 | Tee-Object -Variable deployLines
    if ($LASTEXITCODE -ne 0) {
        throw "modal deploy failed."
    }
}
finally {
    Pop-Location
}

$urls = ($deployLines -join "`n") | Select-String -Pattern "https://[a-zA-Z0-9.-]+\.modal\.run[^\s]*" -AllMatches
Write-Host ""
Write-Host "==> Deployment Complete!" -ForegroundColor Green
if ($urls.Matches.Count -gt 0) {
    Write-Host "Deployed Modal Endpoint URLs:" -ForegroundColor Yellow
    foreach ($match in $urls.Matches) {
        Write-Host "  $($match.Value)" -ForegroundColor White
    }
    Write-Host ""
    Write-Host "Paste the base '...-api...modal.run' HTTPS URL above into KaggleLM -> Settings -> Modal Video Endpoint URL." -ForegroundColor Cyan
} else {
    Write-Host "Copy the '...-api...modal.run' HTTPS URL from the Modal output above into KaggleLM -> Settings -> Modal Video Endpoint URL." -ForegroundColor Cyan
}
