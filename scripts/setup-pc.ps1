$ErrorActionPreference = "Continue"

Write-Host "=== MoshiLine 1-Command Windows PC Setup (`$0 Live Browser Call) ===" -ForegroundColor Cyan

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $parts = @()
  if ($machinePath) { $parts += $machinePath }
  if ($userPath) { $parts += $userPath }
  if ($parts.Count -gt 0) {
    $env:Path = ($parts -join ";")
  }
}

function Find-RealPython {
  if (Get-Command py -ErrorAction SilentlyContinue) {
    foreach ($ver in @("-3.12", "-3.11", "-3.10")) {
      $out = & py $ver --version 2>&1
      if ($LASTEXITCODE -eq 0 -and "$out" -match "Python 3\.") {
        return $true
      }
    }
  }

  $pyCmd = Get-Command python -ErrorAction SilentlyContinue
  if ($pyCmd -and $pyCmd.Source -and ($pyCmd.Source -notmatch "WindowsApps")) {
    $out = & $pyCmd.Source --version 2>&1
    if ($LASTEXITCODE -eq 0 -and "$out" -match "Python 3\.") {
      return $true
    }
  }

  return $false
}

function Test-NodeReady {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { return $false }
  $ver = (& node -p "process.versions.node" 2>$null)
  if ($LASTEXITCODE -ne 0 -or -not $ver) { return $false }
  $major = [int](("$ver").Trim().Split('.')[0])
  return ($major -ge 20)
}

function Install-WingetPackage {
  param(
    [string]$Id,
    [string]$Label,
    [bool]$Optional = $false
  )
  Write-Host "Installing $Label ($Id)..." -ForegroundColor Yellow
  & winget install --id $Id --exact --source winget --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) {
    if ($Optional) {
      Write-Host "Warning: Optional package $Label failed to install; continuing without it." -ForegroundColor Yellow
      return $false
    }
    Write-Host "ERROR: Failed to install $Label ($Id)." -ForegroundColor Red
    return $false
  }
  Refresh-SessionPath
  return $true
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  Write-Host "ERROR: winget was not found on this PC." -ForegroundColor Red
  Write-Host "Install these free tools manually, then re-run:" -ForegroundColor Yellow
  Write-Host "  - Git:        https://git-scm.com/downloads"
  Write-Host "  - Node.js 20+: https://nodejs.org"
  Write-Host "  - Python 3.12: https://www.python.org/downloads/ (check 'Add python.exe to PATH')"
  Write-Host "  - Ollama (opt): https://ollama.com"
  exit 1
}

# 1. Git
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  if (-not (Install-WingetPackage -Id "Git.Git" -Label "Git")) { exit 1 }
} else {
  Write-Host "OK: Git is already installed." -ForegroundColor Green
}

# 2. Node.js LTS (>= 20)
if (-not (Test-NodeReady)) {
  if (-not (Install-WingetPackage -Id "OpenJS.NodeJS.LTS" -Label "Node.js LTS")) { exit 1 }
} else {
  Write-Host "OK: Node.js (>=20) is already installed." -ForegroundColor Green
}

# 3. Python 3.12 (real install, not Windows Store stub)
if (-not (Find-RealPython)) {
  if (-not (Install-WingetPackage -Id "Python.Python.3.12" -Label "Python 3.12")) { exit 1 }
} else {
  Write-Host "OK: Python 3 is already installed." -ForegroundColor Green
}

# 4. Ollama (optional free open-ended local AI brain)
if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  Install-WingetPackage -Id "Ollama.Ollama" -Label "Ollama (free local AI)" -Optional $true | Out-Null
} else {
  Write-Host "OK: Ollama is already installed." -ForegroundColor Green
}

Refresh-SessionPath

# Verify core tools are reachable after PATH refresh
if (-not (Get-Command git -ErrorAction SilentlyContinue) -or -not (Test-NodeReady) -or -not (Find-RealPython)) {
  Write-Host "Note: New tools were installed, so Windows may need a fresh PowerShell window to finish updating PATH." -ForegroundColor Yellow
  Write-Host "Close and reopen PowerShell, then re-run this same command." -ForegroundColor Yellow
  exit 1
}

# 5. Clone or update MoshiLine into $HOME\moshiline
$TargetDir = Join-Path $HOME "moshiline"
$RepoUrl = "https://github.com/oladipsinigami/moshiline.git"

if (Test-Path (Join-Path $TargetDir ".git")) {
  Write-Host "Updating existing repository at $TargetDir ..." -ForegroundColor Cyan
  Push-Location $TargetDir
  & git pull --ff-only
  Pop-Location
} elseif (Test-Path $TargetDir) {
  Write-Host "ERROR: $TargetDir already exists and is not a git repo. Move or rename it and re-run." -ForegroundColor Red
  exit 1
} else {
  Write-Host "Cloning MoshiLine into $TargetDir ..." -ForegroundColor Cyan
  & git clone $RepoUrl $TargetDir
  if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Failed to clone $RepoUrl" -ForegroundColor Red
    exit 1
  }
}

# 6. Hand off to launcher (.venv, edge-tts, faster-whisper, npm install, build, Ollama pull, start, open browser)
$Launcher = Join-Path $TargetDir "scripts\start-free-call.ps1"
if (-not (Test-Path $Launcher)) {
  Write-Host "ERROR: Launcher script not found at $Launcher" -ForegroundColor Red
  exit 1
}

& $Launcher
