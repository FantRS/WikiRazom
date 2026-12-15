param([Parameter(Mandatory=$true)][ValidateSet('start','stop','backup')] [string]$Action)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$root = Join-Path $env:LOCALAPPDATA 'WikiRazom\19'
$bin = Join-Path $root 'pgsql\bin'
$cluster = Join-Path $root 'cluster'
$env:PG_BIN = $bin
$env:PGPASSWORD = (Import-Clixml -LiteralPath "$root\wikirazom.xml").GetNetworkCredential().Password
$env:DATABASE_URL = 'postgresql://wikirazom@127.0.0.1:55419/wikirazom'
$env:HOST = '127.0.0.1'
$env:PORT = '3426'
$env:PUBLIC_URL = 'http://127.0.0.1:3426'
$env:WIKIRAZOM_LOCAL_SETUP = 'postgres-local'
$env:STUDIO_DATA_DIR = "$PWD\data\pg19\studio-pg"
$env:PGLITE_DIR = "$PWD\data\pg19\unused"
$env:STORE = 'postgres'
$env:OPENAI_API_KEY = ''
$env:ANTHROPIC_API_KEY = ''
$env:NODE_ENV = 'development'
if ($Action -eq 'stop') {
    node --import tsx scripts/stop.ts --data ./data/pg19
    if ($LASTEXITCODE) { exit 1 }
    $projectPid = Join-Path $env:LOCALAPPDATA 'WikiRazom\project\server.pid'
    if (Test-Path $projectPid) {
        $projectProcess = (Get-Content $projectPid -Raw | ConvertFrom-Json).pid
        if (Get-Process -Id $projectProcess -ErrorAction SilentlyContinue) {
            Write-Host 'Keeping PostgreSQL running for the project wiki.'
            exit 0
        }
    }
    & "$bin\pg_ctl.exe" status -D $cluster -s
    if (!$LASTEXITCODE) {
        & "$bin\pg_ctl.exe" stop -D $cluster -m smart -w
        exit $LASTEXITCODE
    }
    exit 0
}
& "$bin\pg_ctl.exe" status -D $cluster -s
$started = $LASTEXITCODE -ne 0
if ($started) {
    & "$bin\pg_ctl.exe" start -D $cluster -l "$root\postgres.log" -w
    if ($LASTEXITCODE) { exit 1 }
}
if ($Action -eq 'start') {
    $env:WIKI_IDENTITY = '1'
    $env:WIKI_SCAN = 'defender'
    $env:WIKI_SEMANTIC = '1'
    $env:WIKI_VECTOR_KEY = (Import-Clixml "$root\vector.xml").GetNetworkCredential().Password
    node --import tsx scripts/launch.ts
    exit $LASTEXITCODE
}
if (Test-Path 'data\pg19\server.pid') { throw 'Stop WikiRazom before backing up both stores.' }
node --import tsx scripts/backup.ts
$result = $LASTEXITCODE
if ($started) { & "$bin\pg_ctl.exe" stop -D $cluster -m smart -w }
exit $result
