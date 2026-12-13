param(
  [string]$TargetDir = "",
  [switch]$Reload
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

# Rebuild self-contained panel.html from modular src/panel/ sources before syncing.
$BuildScript = Join-Path $RepoRoot "scripts\build-panel.mjs"
if (Test-Path $BuildScript) {
  node $BuildScript
  if ($LASTEXITCODE -ne 0) {
    throw "build-panel.mjs failed with exit code $LASTEXITCODE"
  }
}

if (-not $TargetDir) {
  $TargetDir = Join-Path (Split-Path -Parent $RepoRoot) ".plugin-runtime\evolve-orca"
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetDir "src") | Out-Null

# Copy only plugin runtime files; never copy .evolve/, .git/, or SQLite WAL files.
foreach ($file in @("orca-plugin.json", "panel.html", "reader.html", "tsconfig.json", "README.md")) {
  $srcPath = Join-Path $RepoRoot $file
  if (Test-Path $srcPath) {
    Copy-Item -Path $srcPath -Destination (Join-Path $TargetDir $file) -Force
  }
}

# Sync src/ cleanly (remove stale files in target src/)
$srcFiles = Get-ChildItem -Path (Join-Path $RepoRoot "src") -File | Where-Object { $_.Name -notlike '*.test.*' }
$srcNames = @($srcFiles | ForEach-Object { $_.Name })
Get-ChildItem -Path (Join-Path $TargetDir "src") -File -ErrorAction SilentlyContinue | ForEach-Object {
  if ($srcNames -notcontains $_.Name) {
    Remove-Item -Path $_.FullName -Force
  }
}
foreach ($f in $srcFiles) {
  Copy-Item -Path $f.FullName -Destination (Join-Path $TargetDir "src\$($f.Name)") -Force
}

# The extension source is needed only at build time.
$ompTarget = Join-Path $TargetDir 'src\omp'
New-Item -ItemType Directory -Force -Path $ompTarget | Out-Null
foreach ($file in @('host.ts', 'asset.ts', 'pi-asset.ts')) {
  Copy-Item -Path (Join-Path $RepoRoot "src\omp\$file") -Destination $ompTarget -Force
}

Write-Host "Synced plugin runtime files to $TargetDir"

if ($Reload) {
  orca plugin dev reload $TargetDir
}
