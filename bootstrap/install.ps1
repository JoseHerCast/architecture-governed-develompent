# Bootstrap the pinned stack on Windows (PowerShell 5.1+ or 7+).
#   powershell -ExecutionPolicy Bypass -File bootstrap\install.ps1 [--dry-run] [--setup-gentle-ai]
# Only checks prerequisites here; all logic lives in tools\agd (one implementation for every OS).
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

function Fail($Message) { Write-Error "agd bootstrap: $Message"; exit 1 }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail "git is required: winget install --id Git.Git -e" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail "Node.js >= 22 is required: winget install --id OpenJS.NodeJS.LTS -e" }
$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 22) { Fail "Node.js >= 22 is required (found $(node --version))" }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail "npm is required (ships with Node.js)" }
if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
  Write-Warning "Go is not installed. Gentle AI has no Windows release binary and installs with 'go install' (Go >= 1.25.10): winget install --id GoLang.Go -e"
}

node (Join-Path $Root "tools\agd\agd.mjs") install @args
exit $LASTEXITCODE
