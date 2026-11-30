<#
  Omnibus TEST instance: work in progress (the books side, shared-core steps) runs here before it
  reaches the live Omnibus. Run from the test folder (D:\Docker\omnibus-books, the "books" branch).
  It never touches the live container, image, port or data.

    .\setup-test.ps1             choose the test port and Windows mounts
    .\deploy-test.ps1            build and start the test instance from this folder's code
    .\deploy-test.ps1 -FreshDb   also replace its database with a cleaned copy of the newest live backup
    .\deploy-test.ps1 -Stop      stop the test instance

  The test server:
    - listens on its own port (PORT in .env.test, 9811 by default): http://localhost:9811
    - keeps its data in .\_test-data (git-ignored), never in the live database
    - sees comics and audiobooks read-only, and a writable COPY of the books (.\_test-data\books-library;
      make or refresh it with: robocopy D:\Books .\_test-data\books-library /MIR)
    - has no API keys and no download clients (backend/tools/sanitizeTestDb.js removes them from the copy)
#>
param(
  [switch]$FreshDb,
  [switch]$Stop,
  [string]$LiveFolder = (Join-Path $PSScriptRoot '..\omnibus'),
  [int]$TimeoutSeconds = 180
)

$ErrorActionPreference = 'Continue'
Set-Location -Path $PSScriptRoot
$Compose = @('compose', '-p', 'omnibus-test', '--env-file', '.env.test', '-f', 'docker-compose.test.yml')

function Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Good($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "XX  $m" -ForegroundColor Red }
function EnvValue([string]$File, [string]$Name) {
  if (-not (Test-Path $File)) { return $null }
  $m = Select-String -Path $File -Pattern "^\s*$Name\s*=\s*(.*?)\s*$" | Select-Object -First 1
  if ($m) { return $m.Matches[0].Groups[1].Value } else { return $null }
}

if ($Stop) { Step "Stopping the test instance"; docker @Compose down; exit $LASTEXITCODE }

# 1. Test settings: created once, with secrets of its own.
if (-not (Test-Path '.env.test')) {
  Copy-Item 'env-test.example' '.env.test'
  $lines = Get-Content '.env.test'
  foreach ($name in 'JWT_SECRET', 'OMNIBUS_SECRET') {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $value = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $lines = $lines -replace "^$name=.*$", "$name=$value"
  }
  Set-Content -Path '.env.test' -Value $lines
  Warn "Created .env.test with test-only secrets. Run .\setup-test.ps1 to choose folders, then .\deploy-test.ps1"
  exit 1
}
foreach ($name in 'COMICS_HOST_PATH', 'AUDIOBOOKS_HOST_PATH', 'JWT_SECRET', 'OMNIBUS_SECRET') {
  if (-not (EnvValue '.env.test' $name)) { Bad "Set $name in .env.test first."; exit 1 }
}
# The books folder is a copy, so test edits and metadata.opf writes never reach D:\Books (2026-11-26).
if (-not (Test-Path '_test-data\books-library')) { Bad "Make the test copy of the books first: robocopy D:\Books .\_test-data\books-library /MIR"; exit 1 }
$Port = EnvValue '.env.test' 'PORT'; if (-not $Port) { $Port = '9811' }
if ($Port -eq '9810') { Bad "PORT 9810 is the live server's port. Use another one (9811) in .env.test."; exit 1 }
# The test server must not share the live secret: with it, it could read the API keys in a copied database.
$liveSecret = EnvValue (Join-Path $LiveFolder '.env') 'OMNIBUS_SECRET'
if ($liveSecret -and $liveSecret -eq (EnvValue '.env.test' 'OMNIBUS_SECRET')) { Bad ".env.test uses the live OMNIBUS_SECRET. Give it its own (delete the line's value and the file, then run again)."; exit 1 }

# 2. Catch server syntax errors before building.
Step "Checking backend/server.js"
docker run --rm -v "${PSScriptRoot}\backend:/b" node:22-alpine node --check /b/server.js
if ($LASTEXITCODE -ne 0) { Bad "server.js has a syntax error - nothing was changed."; exit 1 }
Good "server.js syntax OK"

# 3. Build the test image (the live image is not touched).
Step "Building the test image"
docker @Compose build
if ($LASTEXITCODE -ne 0) { Bad "Build failed."; exit 1 }

# 4. Database: a cleaned copy of the newest live backup, the first time or with -FreshDb.
New-Item -ItemType Directory -Force -Path '_test-data', '_test-data\backups', '_test-data\logs' | Out-Null
if ($FreshDb -or -not (Test-Path '_test-data\omnibus.db')) {
  $src = Get-ChildItem -Path (Join-Path $LiveFolder '_backups\db') -Filter 'omnibus-*.db' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $src) { Bad "No live backup found in $LiveFolder\_backups\db (make one in Settings > Backups)."; exit 1 }
  Step "Replacing the test database with a cleaned copy of $($src.Name)"
  docker @Compose down 2>$null | Out-Null
  Remove-Item '_test-data\omnibus.db', '_test-data\omnibus.db-wal', '_test-data\omnibus.db-shm' -ErrorAction SilentlyContinue
  Copy-Item -Path $src.FullName -Destination '_test-data\omnibus.db'
  docker @Compose run --rm --no-deps omnibus node backend/tools/sanitizeTestDb.js /appdata/omnibus.db
  if ($LASTEXITCODE -ne 0) {
    Remove-Item '_test-data\omnibus.db' -ErrorAction SilentlyContinue
    Bad "Cleaning the copy failed - it was removed so it is never started."; exit 1
  }
  Good "Test database ready (no API keys, no download clients)"
}

# 5. Start and wait for it to answer.
Step "Starting the test instance"
docker @Compose up -d --force-recreate
if ($LASTEXITCODE -ne 0) { Bad "Start failed. Check: docker logs omnibus-test --tail 50"; exit 1 }
Step "Waiting for http://localhost:$Port/api/health"
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline) {
  try {
    $r = Invoke-WebRequest -Uri "http://localhost:$Port/api/health" -UseBasicParsing -TimeoutSec 5
    if ($r.StatusCode -eq 200) { Good "Test instance is up. Sign in and open setup: http://localhost:$Port/books/settings?group=setup"; exit 0 }
  } catch { }
  Start-Sleep -Seconds 3
}
Bad "The test instance did not answer within $TimeoutSeconds seconds. Last log lines:"
docker logs omnibus-test --tail 30
exit 1
