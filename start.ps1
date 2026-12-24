$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $env:HOST) { $env:HOST = '0.0.0.0' }
if (-not $env:PORT) { $env:PORT = '4173' }
Write-Host "Starting Audio Sequencer (WASM + MCP + PQC Security) on $($env:HOST):$($env:PORT)..." -ForegroundColor White
node (Join-Path $root "scripts\serve.mjs")
