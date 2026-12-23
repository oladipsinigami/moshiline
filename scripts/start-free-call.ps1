$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $RootDir

Write-Host "=== MoshiLine Zero-Dollar (`$0) Live Browser Call Launcher ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>=20) is required. Install it from https://nodejs.org/"
}

$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 20) {
  Write-Error "Node.js >=20 is required (found v$(node -p 'process.versions.node'))."
}

$PythonCmd = $null
if (Get-Command python -ErrorAction SilentlyContinue) {
  $PythonCmd = "python"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
  $PythonCmd = "py"
} else {
  Write-Error "Python 3 is required. Install it from https://www.python.org/downloads/"
}

# 1. Create venv & install free neural TTS + multilingual Whisper STT
if (-not (Test-Path ".venv")) {
  Write-Host "[1/5] Creating Python virtual environment (.venv)..."
  & $PythonCmd -m venv .venv
}

$VenvPy = Join-Path $RootDir ".venv\Scripts\python.exe"
$HasVoice = $false
try {
  & $VenvPy -c "import edge_tts, faster_whisper" 2>$null
  if ($LASTEXITCODE -eq 0) { $HasVoice = $true }
} catch {}

if (-not $HasVoice) {
  Write-Host "[2/5] Installing free neural voice engines (edge-tts + faster-whisper)..."
  & $VenvPy -m pip install --quiet --upgrade pip
  & $VenvPy -m pip install --quiet edge-tts faster-whisper
} else {
  Write-Host "[2/5] Voice engines already installed (edge-tts + faster-whisper)."
}

# 2. Install Node deps & build
if (-not (Test-Path "node_modules")) {
  Write-Host "[3/5] Installing Node.js dependencies..."
  npm install
} else {
  Write-Host "[3/5] Node.js dependencies ready."
}

Write-Host "[4/5] Building MoshiLine TypeScript server..."
npm run build

# 3. Optional free local Ollama LLM auto-detection
$LlmMode = if ($env:LLM_PROVIDER) { $env:LLM_PROVIDER } else { "mock" }
$OllamaModel = if ($env:OLLAMA_MODEL) { $env:OLLAMA_MODEL } else { "qwen2.5:3b" }

if ($LlmMode -eq "mock" -and (Get-Command ollama -ErrorAction SilentlyContinue)) {
  $OllamaUp = $false
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 | Out-Null
    $OllamaUp = $true
  } catch {}

  if ($OllamaUp) {
    $Models = (ollama list 2>$null) -join "`n"
    if ($Models -notmatch [regex]::Escape($OllamaModel)) {
      Write-Host "Pulling free local multilingual model ($OllamaModel)..."
      ollama pull $OllamaModel
      $Models = (ollama list 2>$null) -join "`n"
    }
    if ($Models -match [regex]::Escape($OllamaModel)) {
      $LlmMode = "ollama"
      Write-Host "Using FREE local Ollama AI brain: $OllamaModel" -ForegroundColor Green
    }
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

Start-Job -ScriptBlock {
  param($TargetPort, $TargetUrl)
  for ($i = 0; $i -lt 30; $i++) {
    try {
      Invoke-RestMethod -Uri "http://127.0.0.1:$TargetPort/health" -TimeoutSec 1 | Out-Null
      Start-Process $TargetUrl
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
} -ArgumentList $Port, $Url | Out-Null

node dist/index.js
