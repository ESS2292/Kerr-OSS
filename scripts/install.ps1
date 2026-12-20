# Kerr installer for Windows (PowerShell 5.1+) — installs from https://github.com/ESS2292/Kerr-OSS.
$ErrorActionPreference = "Stop"

$Repo = "ESS2292/Kerr-OSS"
$InstallDir = if ($env:KERR_INSTALL_DIR) { $env:KERR_INSTALL_DIR } else { Join-Path $HOME ".local\bin" }
$SrcDir = if ($env:KERR_HOME) { $env:KERR_HOME } else { Join-Path $env:LOCALAPPDATA "Kerr\cli" }

Write-Host "Kerr Windows installer (https://github.com/$Repo)"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js 24+ is required. Install it from https://nodejs.org and re-run."
}
$NodeMajor = [int](node -p 'process.versions.node.split(".")[0]')
if ($NodeMajor -lt 24) {
  throw "Node.js 24+ is required (found $(node -v))."
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "Git is required. Install it from https://git-scm.com and re-run."
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $SrcDir) | Out-Null

if (Test-Path (Join-Path $SrcDir ".git")) {
  Write-Host "Updating existing Kerr checkout in $SrcDir..."
  git -C $SrcDir fetch --depth 1 origin main
  git -C $SrcDir reset --hard origin/main
} else {
  Write-Host "Cloning https://github.com/$Repo.git into $SrcDir..."
  git clone --depth 1 "https://github.com/$Repo.git" $SrcDir
}

Push-Location $SrcDir
try {
  $pnpmCmd = if (Get-Command pnpm.cmd -ErrorAction SilentlyContinue) { "pnpm.cmd" } else { "pnpm" }
  & $pnpmCmd install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { throw "pnpm install failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}

$ShimPath = Join-Path $InstallDir "kerr.cmd"
$Shim = "@echo off`r`nnode `"$SrcDir\scripts\kerr-cli.mjs`" %*`r`n"
[System.IO.File]::WriteAllText($ShimPath, $Shim, (New-Object System.Text.UTF8Encoding $false))

Write-Host ""
Write-Host "Installed kerr CLI shim to $ShimPath"
if ($env:PATH -notlike "*$InstallDir*") {
  Write-Host "Add `"$InstallDir`" to your user PATH, then open a new terminal and run: kerr doctor"
}
Write-Host "Run 'kerr' to start Kerr or 'kerr doctor' to verify your environment."
