$ErrorActionPreference = "Continue"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
Set-Location $RootDir

Write-Host "=== MoshiLine Zero-Dollar (`$0) Live Browser Call Launcher ===" -ForegroundColor Cyan

function Find-RealPython {
  # Prefer py launcher with 3.12 -> 3.11 -> 3.10 so we avoid Windows Store stubs and too-new versions
  if (Get-Command py -ErrorAction SilentlyContinue) {
    foreach ($ver in @("-3.12", "-3.11", "-3.10")) {
      $out = & py $ver --version 2>&1
      if ($LASTEXITCODE -eq 0 -and "$out" -match "Python 3\.") {
        return @{ Exe = "py"; Args = @($ver) }
      }
    }
  }

  $pyCmd = Get-Command python -ErrorAction SilentlyContinue
  if ($pyCmd -and $pyCmd.Source -and ($pyCmd.Source -notmatch "WindowsApps")) {
    $out = & $pyCmd.Source --version 2>&1
    if ($LASTEXITCODE -eq 0 -and "$out" -match "Python 3\.") {
      return @{ Exe = $pyCmd.Source; Args = @() }
    }
  }

  if (Get-Command py -ErrorAction SilentlyContinue) {
    $out = & py -3 --version 2>&1
    if ($LASTEXITCODE -eq 0 -and "$out" -match "Python 3\.") {
      return @{ Exe = "py"; Args = @("-3") }
    }
  }

  return $null
}

function Test-OllamaUp {
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 -ErrorAction Stop | Out-Null
    return $true
  } catch {
    return $false
  }
}

# Check Node.js >= 20
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "ERROR: Node.js (>=20) is required. Install it from https://nodejs.org/" -ForegroundColor Red
  exit 1
}

$NodeVersion = (& node -p "process.versions.node").Trim()
$NodeMajor = [int]($NodeVersion.Split('.')[0])
if ($NodeMajor -lt 20) {
  Write-Host "ERROR: Node.js >=20 is required (found v$NodeVersion)." -ForegroundColor Red
  exit 1
}

# Check real Python 3 (ignoring Microsoft Store WindowsApps stub)
$PythonSpec = Find-RealPython
if ($null -eq $PythonSpec) {
  Write-Host "ERROR: Real Python 3 (3.10-3.12 recommended) was not found." -ForegroundColor Red
  Write-Host "Install Python 3.12 from https://www.python.org/downloads/ and check 'Add python.exe to PATH'." -ForegroundColor Yellow
  exit 1
}

$PythonExe = $PythonSpec.Exe
$PythonArgs = $PythonSpec.Args
$VenvDir = Join-Path $RootDir ".venv"
$VenvPy = Join-Path $VenvDir "Scripts\python.exe"

# 1. Create or repair .venv
$VenvValid = $false
if (Test-Path $VenvPy) {
  & $VenvPy --version 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) {
    $VenvValid = $true
  }
}

if (-not $VenvValid) {
  if (Test-Path $VenvDir) {
    Write-Host "[1/5] Recreating broken Python virtual environment (.venv)..." -ForegroundColor Yellow
    Remove-Item -Recurse -Force $VenvDir
  } else {
    Write-Host "[1/5] Creating Python virtual environment (.venv)..."
  }
  & $PythonExe @PythonArgs -m venv .venv
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPy)) {
    Write-Host "ERROR: Failed to create Python virtual environment (.venv)." -ForegroundColor Red
    exit 1
  }
}

# 2. Install free neural TTS + multilingual Whisper STT
$HasVoice = $false
& $VenvPy -c "import edge_tts, faster_whisper" 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  $HasVoice = $true
}

if (-not $HasVoice) {
  Write-Host "[2/5] Installing free neural voice engines (edge-tts + faster-whisper)..."
  & $VenvPy -m pip install --quiet --upgrade pip
  & $VenvPy -m pip install --quiet edge-tts faster-whisper
  if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Failed to install edge-tts and faster-whisper." -ForegroundColor Red
    exit 1
  }
} else {
  Write-Host "[2/5] Voice engines already installed (edge-tts + faster-whisper)."
}

# 3. Install Node dependencies & build
if (-not (Test-Path (Join-Path $RootDir "node_modules"))) {
  Write-Host "[3/5] Installing Node.js dependencies..."
  & npm install
  if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: npm install failed." -ForegroundColor Red
    exit 1
  }
} else {
  Write-Host "[3/5] Node.js dependencies ready."
}

Write-Host "[4/5] Building MoshiLine TypeScript server..."
& npm run build
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: npm run build failed." -ForegroundColor Red
  exit 1
}

# 4. Optional free local Ollama LLM auto-detection & auto-start
$LlmMode = if ($env:LLM_PROVIDER) { $env:LLM_PROVIDER } else { "mock" }
$OllamaModel = if ($env:OLLAMA_MODEL) { $env:OLLAMA_MODEL } else { "qwen2.5:3b" }
$OllamaProc = $null

if ($LlmMode -eq "mock" -and (Get-Command ollama -ErrorAction SilentlyContinue)) {
  $OllamaUp = Test-OllamaUp
  if (-not $OllamaUp) {
    Write-Host "Starting local Ollama server..."
    try {
      $OllamaProc = Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden -PassThru
    } catch {}
    for ($i = 0; $i -lt 15; $i++) {
      if (Test-OllamaUp) {
        $OllamaUp = $true
        break
      }
      Start-Sleep -Seconds 1
    }
  }

  if ($OllamaUp) {
    $Models = (& ollama list 2>$null) -join "`n"
    if ($Models -notmatch [regex]::Escape($OllamaModel)) {
      Write-Host "Pulling free local multilingual model ($OllamaModel)..."
      & ollama pull $OllamaModel
      $Models = (& ollama list 2>$null) -join "`n"
    }
    if ($Models -match [regex]::Escape($OllamaModel)) {
      $LlmMode = "ollama"
      Write-Host "Using FREE local Ollama AI brain: $OllamaModel" -ForegroundColor Green
    }
  } else {
    Write-Host "Ollama is installed but did not respond at 127.0.0.1:11434; continuing with mock brain." -ForegroundColor Yellow
  }
}

if ($LlmMode -eq "mock") {
  Write-Host "Tip: Using `$0 mock brain. For free open-ended AI conversations, install Ollama (https://ollama.com) and run: ollama pull qwen2.5:3b" -ForegroundColor Yellow
}

$Port = if ($env:PORT) { $env:PORT } else { "8080" }
$CallbackDelay = if ($env:CALLBACK_DELAY_SECONDS) { $env:CALLBACK_DELAY_SECONDS } else { "4" }
$Url = "http://127.0.0.1:$Port/simulator"

$env:PORT = $Port
$env:LLM_PROVIDER = $LlmMode
$env:OLLAMA_MODEL = $OllamaModel
$env:LOCAL_VOICE_ENABLED = "true"
$env:LOCAL_VOICE_PYTHON = $VenvPy
$env:CALLBACK_DELAY_SECONDS = $CallbackDelay

Write-Host "[5/5] Starting MoshiLine live voice server on $Url ..." -ForegroundColor Green
Write-Host "Use headphones for best barge-in (or toggle Echo Guard: On in the phone screen)." -ForegroundColor Cyan

Start-Job -ScriptBlock {
  param($TargetPort, $TargetUrl)
  for ($i = 0; $i -lt 40; $i++) {
    try {
      Invoke-RestMethod -Uri "http://127.0.0.1:$TargetPort/health" -TimeoutSec 1 -ErrorAction Stop | Out-Null
      Start-Process $TargetUrl
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
} -ArgumentList $Port, $Url | Out-Null

try {
  & node dist/index.js
} finally {
  if ($null -ne $OllamaProc -and -not $OllamaProc.HasExited) {
    Stop-Process -Id $OllamaProc.Id -Force -ErrorAction SilentlyContinue
  }
}
