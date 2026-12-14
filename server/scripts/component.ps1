param([Parameter(Mandatory=$true)][ValidateSet('identity','search')] [string]$Component)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'WikiRazom\19'
if ($Component -eq 'identity') {
    Set-Location -LiteralPath "$root\keycloak\keycloak-26.8.2"
    & .\bin\kc.bat start-dev --http-host=127.0.0.1 --http-port=18419 --hostname=http://127.0.0.1:18419 --log-level=warn
} else {
    Set-Location -LiteralPath "$root\qdrant"
    $env:QDRANT__SERVICE__HOST = '127.0.0.1'
    $env:QDRANT__SERVICE__HTTP_PORT = '16433'
    $env:QDRANT__SERVICE__GRPC_PORT = '16434'
    $env:QDRANT__SERVICE__API_KEY = (Import-Clixml "$root\vector.xml").GetNetworkCredential().Password
    & .\qdrant.exe --disable-telemetry
}
exit $LASTEXITCODE
