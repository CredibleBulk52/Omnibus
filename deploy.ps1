<#
  Omnibus deploy - check, build, start, verify, and roll back automatically if
  the new version doesn't come up healthy.

  Run from the Omnibus folder (the one with docker-compose.yml):
    .\deploy.ps1              build and deploy the code in this folder
    .\deploy.ps1 -Rollback    switch back to the version that ran before the last deploy

  The running app keeps serving while the new image builds. If the build fails,
  nothing changes. If the new version starts but doesn't answer its health
  check, the previous version is put back.
#>
param(
  [switch]$Rollback,
  [switch]$AllowLegacyRestart,
  [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Continue'
Set-Location -Path $PSScriptRoot

$Compose   = 'docker-compose.yml'
# Folders chosen in Settings > Folders (backend/storage.js, 2026-12-05): written before each start from storage.json
# in the data volume, and used with docker-compose.yml so .env no longer has to name them.
$StorageFile = Join-Path $PSScriptRoot 'docker-compose.storage.yml'
$StoragePrev = "$StorageFile.prev"
$Image     = 'omnibus-omnibus'
$Container = 'omnibus'
$Port      = 9810

# docker compose with the folders from Settings when they are set.
function Compose {
  $files = @('-f', $Compose)
  if ((Test-Path $StorageFile) -and (Get-Item $StorageFile).Length -gt 0) { $files += @('-f', $StorageFile) }
  docker compose @files @args
}

# The folders the previous version ran with, put back when this deploy is rolled back.
function Restore-PreviousFolders {
  if (Test-Path $StoragePrev) { Copy-Item $StoragePrev $StorageFile -Force }
  elseif (Test-Path $StorageFile) { Remove-Item $StorageFile }
}

function Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Good($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "XX  $m" -ForegroundColor Red }

# Wait until $Url answers with HTTP 200 (or, with -AnyResponse, any HTTP reply).
function Wait-Healthy([string]$Url, [switch]$AnyResponse) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
      if ($r.StatusCode -eq 200) { return $true }
    } catch {
      if ($AnyResponse -and $_.Exception.Response) { return $true }
    }
    Start-Sleep -Seconds 3
  }
  return $false
}

# Ask the current container to stop admitting mutations and finish owned work.
# A timeout aborts replacement; it is never permission to kill the writer.
function Resume-Writes {
  docker exec $Container test -f /app/backend/deployControl.js 2>$null
  if ($LASTEXITCODE -ne 0) { return }
  docker exec $Container node backend/deployControl.js resume 2>$null | Out-Null
}
function Drain-Writes {
  $running = docker inspect -f '{{.State.Running}}' $Container 2>$null
  if ($LASTEXITCODE -ne 0 -or $running -ne 'true') { return $true }
  docker exec $Container test -f /app/backend/deployControl.js 2>$null
  if ($LASTEXITCODE -ne 0) {
    if ($AllowLegacyRestart) { Warn "Legacy restart: the running version cannot drain work. Existing recovery holds are preserved."; return $true }
    Bad "This running version predates safe deployment draining. For the first upgrade only, use -AllowLegacyRestart when no metadata operation is actively running (an existing recovery hold already pauses writes)."
    return $false
  }
  Step "Pausing new metadata work and waiting for active writes (up to 120 seconds)"
  docker exec $Container node backend/deployControl.js drain | Out-Host
  if ($LASTEXITCODE -eq 0) { Good "Library writes drained"; return $true }
  Bad "Drain failed or timed out. The running container will NOT be replaced."
  Resume-Writes
  return $false
}

function Restore-Previous {
  docker image inspect "${Image}:previous" > $null 2>&1
  if ($LASTEXITCODE -ne 0) { Bad "No previous image saved - nothing to roll back to."; return $false }
  if (-not (Drain-Writes)) { return $false }
  docker tag "${Image}:previous" "${Image}:latest"
  if ($LASTEXITCODE -ne 0) { Resume-Writes; return $false }
  Compose up -d --no-build --force-recreate
  if ($LASTEXITCODE -ne 0) { Resume-Writes; return $false }
  # The previous build may predate /api/health, so accept any reply from the web root.
  if (Wait-Healthy "http://localhost:$Port/" -AnyResponse) { Good "Previous version is running again."; return $true }
  Bad "Previous version did not come up either. Check: docker logs $Container --tail 50"
  return $false
}

if ($Rollback) {
  Step "Rolling back to the previous image"
  if (Restore-Previous) { exit 0 } else { exit 1 }
}

# 1. Uncommitted changes are deployed too - just make that visible.
$dirty = git status --porcelain 2>$null
if ($dirty) { Warn "Deploying uncommitted changes (they are not in GitHub yet)." }

# 2. Catch server syntax errors before touching anything.
Step "Checking backend/server.js"
docker run --rm -v "${PSScriptRoot}\backend:/b" node:22-alpine node --check /b/server.js
if ($LASTEXITCODE -ne 0) { Bad "server.js has a syntax error - nothing was changed."; exit 1 }
Good "server.js syntax OK"

# 2b. (Removed 2026-12-05.) OMNIBUS_SECRET is no longer added to .env: Omnibus keeps its secrets in the data volume
#     (/appdata/secrets.json, backend/hostSecrets.js) and makes them for a new install. A new one written into .env here
#     would replace the kept one and lock the stored API keys.

# 3. Save the running image as the rollback point.
$current = docker inspect -f '{{.Image}}' $Container 2>$null
if ($LASTEXITCODE -eq 0 -and $current) {
  docker tag $current "${Image}:previous"
  Good "Saved the running version as ${Image}:previous"
} else {
  Warn "No running container found - there will be no rollback point."
}

# 4. Build while the current version keeps running.
Step "Building (the app stays up meanwhile)"
Compose build
if ($LASTEXITCODE -ne 0) { Bad "Build failed - the running version was left untouched."; exit 1 }

# 4b. The folders from Settings > Folders. The first time, they are filled in from the folders mounted now (the .env
#     values), so nothing changes; after that, a folder changed in Settings is mounted from this deploy on.
Step "Reading the folders from Settings > Folders"
$vol = docker inspect -f '{{range .Mounts}}{{if eq .Destination "/appdata"}}{{.Name}}{{end}}{{end}}' $Container 2>$null
if (-not $vol) { $vol = ((Split-Path -Leaf $PSScriptRoot).ToLower() -replace '[^a-z0-9_-]', '') + '_omnibus-data' }
$mounts = docker inspect -f '{{json .Mounts}}' $Container 2>$null
if ($LASTEXITCODE -ne 0 -or -not $mounts) { $mounts = '[]' }
if (Test-Path $StorageFile) { Copy-Item $StorageFile $StoragePrev -Force } elseif (Test-Path $StoragePrev) { Remove-Item $StoragePrev }
# UTF-8 both ways, so folder names with accents survive the trip through docker run.
$encWas = @([Console]::OutputEncoding, $OutputEncoding)
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8
$yaml = $mounts | docker run --rm -i -v "${vol}:/appdata" "${Image}:latest" node scripts/storage-compose.cjs --seed --repo "$PSScriptRoot"
$storageExit = $LASTEXITCODE
[Console]::OutputEncoding = $encWas[0]; $OutputEncoding = $encWas[1]
if ($storageExit -eq 0) {
  $text = ($yaml | Out-String).Trim()
  if ($text) {
    [System.IO.File]::WriteAllText($StorageFile, $text + "`n", $utf8)
    Good "Using the folders from Settings > Folders (docker-compose.storage.yml)."
  } else {
    if (Test-Path $StorageFile) { Remove-Item $StorageFile }
    Warn "No folders set in Settings > Folders yet: the folders in .env are used."
  }
} else {
  Warn "Could not read Settings > Folders; the last docker-compose.storage.yml (if any) is used."
}

# 5. Drain the running version before replacement.
if (-not (Drain-Writes)) { exit 1 }

# Start the new version.
Step "Starting the new version"
Compose up -d
if ($LASTEXITCODE -ne 0) {
  Resume-Writes
  Bad "Start failed - rolling back."
  Restore-PreviousFolders
  Restore-Previous | Out-Null
  exit 1
}

# Compose may keep the same container when its image has not changed.
Resume-Writes

# 6. Confirm it actually works.
Step "Waiting for http://localhost:$Port/api/health"
if (Wait-Healthy "http://localhost:$Port/api/health") {
  Good "Deployed. To undo: .\deploy.ps1 -Rollback"
  # The code works; also confirm the comics folder is visible. A missing
  # folder is a drive-sharing problem, not a code problem, so no rollback.
  try {
    $h = Invoke-RestMethod -Uri "http://localhost:$Port/api/health" -TimeoutSec 10
    if ($h.comics -eq $false) {
      Warn "The comics folder (/comics) is missing or empty inside the container."
      $now  = if (Test-Path $StorageFile) { Get-Content -Raw $StorageFile } else { '' }
      $prev = if (Test-Path $StoragePrev) { Get-Content -Raw $StoragePrev } else { '' }
      if ($now -ne $prev) {
        # The folders changed with this deploy and the comics folder is now missing: put the previous version and its
        # folders back.
        Bad "The comics folder chosen in Settings > Folders is not visible. Rolling back; check the folder in Settings."
        Restore-PreviousFolders
        if (Restore-Previous) { exit 1 } else { exit 2 }
      }
      Warn "Check that the drive is shared with Docker Desktop and the comics folder is set in Settings > Folders (or .env), then deploy again."
    } else { Good "Comics folder is visible." }
  } catch { }
  # The folders in use now match Settings; with them and the secrets kept in the data volume, .env is not needed.
  docker exec $Container node scripts/storage-compose.cjs --applied 2>$null | Out-Null
  docker exec $Container test -f /appdata/secrets.json 2>$null
  if ($LASTEXITCODE -eq 0 -and (Test-Path $StorageFile)) {
    Good "Folders and secrets now live in Omnibus (Settings > Folders, and /appdata/secrets.json)."
    if (Test-Path (Join-Path $PSScriptRoot '.env')) { Warn "You can retire .env: first keep a private copy of the secrets with: docker cp ${Container}:/appdata/secrets.json .\omnibus-secrets.json (then store it somewhere safe and delete it here)." }
  }
  exit 0
}

Bad "The new version did not become healthy within $TimeoutSeconds seconds. Last log lines:"
docker logs $Container --tail 30
Step "Rolling back"
Restore-PreviousFolders
if (Restore-Previous) { exit 1 } else { exit 2 }
