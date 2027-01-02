# Install or update Goaal on Windows: the goaal command, and its server from npm.
# It needs Node.js 22.13 or newer: https://nodejs.org
#
#   irm https://goaal.app/install.ps1 | iex
#
# Options (environment variables):
#   GOAAL_VERSION       a release such as 1.2.0 (default: the latest release)
#   GOAAL_INSTALL_DIR   where goaal.exe goes (default: %LOCALAPPDATA%\Programs\goaal)
#   GOAAL_NO_MODIFY_PATH=1   do not add the folder to your user PATH
#   GOAAL_DOWNLOAD_URL  download from this folder instead of GitHub Releases (mirrors, tests)
#   GOAAL_SERVER_PACKAGE  the npm package to install as the server (default: goaal-server, in the same version)
#   GOAAL_RELEASE_KEY   the public key of whoever signed a mirror's own programs (default: Goaal's)
# Works in Windows PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Goaal's public release key. scripts/sign-release.ts puts it here. While it is empty, no release is signed yet.
$RELEASE_KEY = ''

$Repo = 'AyoAyomide/Goaal'
$Version = if ($env:GOAAL_VERSION) { $env:GOAAL_VERSION } else { 'latest' }
$InstallDir = if ($env:GOAAL_INSTALL_DIR) { $env:GOAAL_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\goaal' }
# Windows on Arm runs the x64 binary through emulation.
$Asset = 'goaal-windows-x64.exe'

if ($Version -ne 'latest' -and $Version -notmatch '\A[vV]?[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?\z') {
  throw "Invalid GOAAL_VERSION: $Version"
}

if ($env:GOAAL_DOWNLOAD_URL) { $Base = $env:GOAAL_DOWNLOAD_URL.TrimEnd('/') }
elseif ($Version -eq 'latest') { $Base = "https://github.com/$Repo/releases/latest/download" }
else { $Base = "https://github.com/$Repo/releases/download/v$($Version.TrimStart('v', 'V'))" }

# Enforce TLS 1.2+ without keeping weak legacy protocols enabled.
$Protocols = [Net.SecurityProtocolType]::Tls12
if ([Enum]::IsDefined([Net.SecurityProtocolType], 'Tls13')) {
  $Protocols = $Protocols -bor [Enum]::Parse([Net.SecurityProtocolType], 'Tls13')
}
[Net.ServicePointManager]::SecurityProtocol = $Protocols

function Get-File($Url, $Path) {
  if ($Url -like 'file://*') {
    if (-not ($env:GOAAL_DOWNLOAD_URL -and $env:GOAAL_DOWNLOAD_URL -like 'file://*')) {
      throw "Refusing file:// download URL without GOAAL_DOWNLOAD_URL: $Url"
    }
    Copy-Item -LiteralPath ([Uri]$Url).LocalPath -Destination $Path
  } elseif ($Url -like 'https://*') {
    Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing
  } else {
    throw "Refusing insecure download URL: $Url"
  }
}

# Is this really from Goaal? The programs come from GitHub, and the key from goaal.app, so one of them alone can't fool it.
function Test-Signature($Path, $Signature, $PublicKey) {
  # Windows PowerShell 5.1 can't read a public key file. In one of 3072 bits, the modulus is the 384 bytes before the last 5,
  # and those say that the exponent is 65537.
  $Der = [Convert]::FromBase64String($PublicKey)
  if ($Der.Length -ne 422) { throw 'The release key must be an RSA key of 3072 bits.' }
  $Numbers = New-Object Security.Cryptography.RSAParameters
  $Numbers.Modulus = [byte[]]$Der[33..416]
  $Numbers.Exponent = [byte[]](1, 0, 1)
  $Rsa = [Security.Cryptography.RSA]::Create()
  try {
    $Rsa.ImportParameters($Numbers)
    return $Rsa.VerifyData([IO.File]::ReadAllBytes($Path), [IO.File]::ReadAllBytes($Signature), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  } finally { $Rsa.Dispose() }
}

$Temp = Join-Path ([IO.Path]::GetTempPath()) ("goaal-install-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  Write-Host "Downloading $Asset ($Version)..."
  $Download = Join-Path $Temp 'goaal.exe'
  Get-File "$Base/$Asset" $Download
  Get-File "$Base/SHA256SUMS" (Join-Path $Temp 'SHA256SUMS')
  # A folder on this computer needs no signature, unless someone names the key.
  $Key = if ($env:GOAAL_RELEASE_KEY) { $env:GOAAL_RELEASE_KEY } elseif ($Base -like 'file://*') { '' } else { $RELEASE_KEY }
  if ($Key) {
    try { Get-File "$Base/SHA256SUMS.sig" (Join-Path $Temp 'SHA256SUMS.sig') }
    catch { throw "This release has no signature, so nothing was installed: $Base/SHA256SUMS.sig" }
    if (-not (Test-Signature (Join-Path $Temp 'SHA256SUMS') (Join-Path $Temp 'SHA256SUMS.sig') $Key)) { throw 'The signature is not from Goaal, so nothing was installed.' }
  }
  $Lines = @(Get-Content (Join-Path $Temp 'SHA256SUMS') | Where-Object { ($_ -split '\s+\*?')[1] -eq $Asset })
  if ($Lines.Count -ne 1) { throw "SHA256SUMS has no unique entry for $Asset" }
  $Expected = ($Lines[0] -split '\s+')[0].ToLower()
  if ($Expected -notmatch '\A[0-9a-f]{64}\z') { throw "SHA256SUMS has an invalid SHA-256 entry for $Asset" }
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Download).Hash.ToLower()
  if ($Actual -ne $Expected) { throw "Checksum mismatch for $Asset; the download may be damaged, so nothing was installed." }
  # An older release has a good signature too. So whoever asks for a version must get that one.
  if ($Key -and $Version -ne 'latest') {
    $Got = "$(& $Download --version)".Trim()
    if ($Got -ne $Version.TrimStart('v', 'V')) { throw "Asked for Goaal $($Version.TrimStart('v', 'V')) but got '$Got', so nothing was installed." }
  }

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $Target = Join-Path $InstallDir 'goaal.exe'
  $WasRunning = $false
  if (Test-Path -LiteralPath $Target) {
    try {
      $WasRunning = (& $Target status | Out-String) -match '"running": true'
      if ($WasRunning) { & $Target stop | Out-Null }
    } catch { }
    # A running goaal.exe (for example an agent's MCP server) cannot be overwritten,
    # but it can be renamed; the old copy is removed on the next update.
    $Old = "$Target.old"
    Remove-Item -LiteralPath $Old -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Old) { $Old = "$Target.$([Guid]::NewGuid()).old" }
    Move-Item -LiteralPath $Target -Destination $Old -Force
  }
  Move-Item -LiteralPath $Download -Destination $Target -Force
  $Installed = "$(& $Target --version)".Trim()
  if ($Installed -notmatch '\A[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?\z') {
    throw "Unexpected version reported by ${Target}: $Installed"
  }
  Write-Host "Installed Goaal $Installed to $Target"

  # The server keeps the goals. Goaal 2.0 and older have it inside.
  $Missing = ''
  if ($Installed -notmatch '^([01]\.|2\.0\.)') {
    $Package = if ($env:GOAAL_SERVER_PACKAGE) { $env:GOAAL_SERVER_PACKAGE } else { "goaal-server@$Installed" }
    # npm.cmd, because Windows often refuses to run npm.ps1.
    $Npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    $Node = if (Get-Command node -ErrorAction SilentlyContinue) { "$(node --version)".Trim().TrimStart('v') -replace '-.*' } else { '0.0' }
    if (-not $Npm -or [Version]$Node -lt [Version]'22.13') {
      $Missing = 'Goaal needs Node.js 22.13 or newer. Install it from https://nodejs.org, open a new PowerShell window, then run this installer again.'
    } else {
      Write-Host "Installing Goaal's server with npm..."
      & $Npm.Source install -g --no-fund --no-audit --loglevel=error $Package | Out-Null
      if ($LASTEXITCODE -eq 0) { Write-Host "Installed Goaal's server." }
      else { $Missing = "npm could not install Goaal's server. Run this yourself: npm install -g $Package" }
    }
  }
  if ($WasRunning -and -not $Missing) { & $Target start --no-open | Out-Null; Write-Host 'Restarted the Goaal app.' }

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $Parts = @($UserPath -split ';' | Where-Object { $_ })
  if (($Parts -notcontains $InstallDir) -and ($env:GOAAL_NO_MODIFY_PATH -ne '1')) {
    [Environment]::SetEnvironmentVariable('Path', (($Parts + $InstallDir) -join ';'), 'User')
    $env:Path = "$env:Path;$InstallDir"
    Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use it everywhere."
  }

  Write-Host ''
  if ($Missing) { throw $Missing }
  Write-Host 'Next steps:'
  Write-Host '  goaal start            open the Goaal app'
  Write-Host '  goaal connect claude   let Claude use your goals (also: cursor, codex)'
} finally {
  Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
}
