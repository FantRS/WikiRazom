param([ValidateSet('start','stop','open','login')][string]$Action='open')
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$dir = Join-Path $env:LOCALAPPDATA 'WikiRazom\project'
$root = Join-Path $env:LOCALAPPDATA 'WikiRazom\19'
$isolated = Join-Path $env:LOCALAPPDATA 'WikiRazom\project-pg19'
$env:WIKI_PROJECT_ISOLATED = '0'
if (Test-Path -LiteralPath "$isolated\cluster\PG_VERSION") {
  $root = $isolated
  $env:WIKI_PROJECT_ISOLATED = '1'
}
$bin = "$root\pgsql\bin"
$env:PUBLIC_URL='http://localhost:3435'
$profilePath = "$dir\owner.xml"
if($Action -eq 'stop'){
  node --import tsx scripts/stop.ts --data $dir
  exit $LASTEXITCODE
}
if($Action -eq 'login'){
  Set-Clipboard -Value (Import-Clixml $profilePath).GetNetworkCredential().Password
  Write-Host 'owner@wiki.local - password copied'
  exit
}
if($Action -eq 'open'){
  try { $null=Invoke-WebRequest "$env:PUBLIC_URL/api/auth/setup" -UseBasicParsing -TimeoutSec 3 }
  catch {
    Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy RemoteSigned -File scripts/project-wiki.ps1 start' -WorkingDirectory $PWD.Path
    for($i=0;$i -lt 60;$i++){
      Start-Sleep -Seconds 1
      try { $null=Invoke-WebRequest "$env:PUBLIC_URL/api/auth/setup" -UseBasicParsing -TimeoutSec 2; break } catch {}
    }
    if($i -ge 60){throw 'Project wiki start failed'}
  }
  $url=$env:PUBLIC_URL
  if(Test-Path "$dir\sync.json"){ $url+='/p/'+(Get-Content "$dir\sync.json" -Raw | ConvertFrom-Json).pages.index.id }
  Start-Process $url
  exit
}
$null=New-Item -ItemType Directory -Force -Path $dir
& "$bin\pg_ctl.exe" status -D "$root\cluster" -s
if($LASTEXITCODE){
  & "$bin\pg_ctl.exe" start -D "$root\cluster" -l "$root\postgres.log" -w
  if($LASTEXITCODE){throw 'PostgreSQL'}
}
if(!(Test-Path $profilePath)){
  $bytes=New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secure=[Security.SecureString]::new()
  foreach($letter in [Convert]::ToBase64String($bytes).ToCharArray()){ $secure.AppendChar($letter) }
  [PSCredential]::new('owner@wiki.local',$secure) | Export-Clixml -LiteralPath $profilePath -NoClobber
}
$env:WIKI_PROJECT_PASSWORD=(Import-Clixml $profilePath).GetNetworkCredential().Password
$env:PGPASSWORD=(Import-Clixml "$root\wikirazom.xml").GetNetworkCredential().Password
$env:WIKI_SCAN='defender'
$env:OPENAI_API_KEY=''
$env:ANTHROPIC_API_KEY=''
node --import tsx scripts/project-wiki.mjs
exit $LASTEXITCODE
