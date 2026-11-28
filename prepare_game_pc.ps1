param(
  [Parameter(Mandatory = $true)]
  [string]$GameDir,
  [string]$RemoteGame = "",
  [string]$OutDir = "",
  [ValidateSet("fast", "medium", "thorough")]
  [string]$Quality = "fast",
  [int]$Jobs = 0
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$AstcDir = Join-Path $RepoRoot ".tools\astcenc"
$AstcExe = Join-Path $AstcDir "bin\astcenc-avx2.exe"

if (-not (Test-Path $AstcExe)) {
  Write-Host "Downloading ARM astcenc 4.7.0 (Windows x64)..." -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path $AstcDir | Out-Null
  $Zip = Join-Path $AstcDir "astcenc-4.7.0-windows-x64.zip"
  Invoke-WebRequest -Uri "https://github.com/ARM-software/astc-encoder/releases/download/4.7.0/astcenc-4.7.0-windows-x64.zip" -OutFile $Zip
  Expand-Archive -Path $Zip -DestinationPath $AstcDir -Force
  Remove-Item $Zip -Force
}

$ArgsList = @((Join-Path $RepoRoot "tools\pc-prepare-astc.mjs"), "--game", $GameDir, "--quality", $Quality)
if ($RemoteGame) { $ArgsList += @("--remote-game", $RemoteGame) }
if ($OutDir) { $ArgsList += @("--out", $OutDir) }
if ($Jobs -gt 0) { $ArgsList += @("--jobs", "$Jobs") }

& node @ArgsList
exit $LASTEXITCODE
