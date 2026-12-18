# Install or update Goaal on Windows. No Node or npm needed.
#
#   irm https://raw.githubusercontent.com/AyoAyomide/Goaal/main/public/install.ps1 | iex
#
# Options (environment variables):
#   GOAAL_VERSION       a release such as 1.2.0 (default: the latest release)
#   GOAAL_INSTALL_DIR   where goaal.exe goes (default: %LOCALAPPDATA%\Programs\goaal)
#   GOAAL_NO_MODIFY_PATH=1   do not add the folder to your user PATH
#   GOAAL_DOWNLOAD_URL  download from this folder instead of GitHub Releases (mirrors, tests)
# Works in Windows PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = 'AyoAyomide/Goaal'
$Version = if ($env:GOAAL_VERSION) { $env:GOAAL_VERSION } else { 'latest' }
$InstallDir = if ($env:GOAAL_INSTALL_DIR) { $env:GOAAL_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\goaal' }
# Windows on Arm runs the x64 binary through emulation.
$Asset = 'goaal-windows-x64.exe'

if ($env:GOAAL_DOWNLOAD_URL) { $Base = $env:GOAAL_DOWNLOAD_URL.TrimEnd('/') }
elseif ($Version -eq 'latest') { $Base = "https://github.com/$Repo/releases/latest/download" }
else { $Base = "https://github.com/$Repo/releases/download/v$($Version.TrimStart('v'))" }

# Windows PowerShell 5.1 may default to old TLS versions that GitHub refuses.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Get-File($Url, $Path) {
  if ($Url -like 'file://*') { Copy-Item -LiteralPath ([Uri]$Url).LocalPath -Destination $Path }
  else { Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing }
}

$Temp = Join-Path ([IO.Path]::GetTempPath()) ("goaal-install-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  Write-Host "Downloading $Asset ($Version)..."
  $Download = Join-Path $Temp 'goaal.exe'
  Get-File "$Base/$Asset" $Download
  Get-File "$Base/SHA256SUMS" (Join-Path $Temp 'SHA256SUMS')
  $Line = Get-Content (Join-Path $Temp 'SHA256SUMS') | Where-Object { ($_ -split '\s+\*?')[1] -eq $Asset } | Select-Object -First 1
  if (-not $Line) { throw "SHA256SUMS has no entry for $Asset" }
  $Expected = ($Line -split '\s+')[0].ToLower()
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Download).Hash.ToLower()
  if ($Actual -ne $Expected) { throw "Checksum mismatch for $Asset; the download may be damaged, so nothing was installed." }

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
  Write-Host "Installed Goaal $(& $Target --version) to $Target"
  if ($WasRunning) { & $Target start --no-open | Out-Null; Write-Host 'Restarted the Goaal app.' }

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $Parts = @($UserPath -split ';' | Where-Object { $_ })
  if (($Parts -notcontains $InstallDir) -and ($env:GOAAL_NO_MODIFY_PATH -ne '1')) {
    [Environment]::SetEnvironmentVariable('Path', (($Parts + $InstallDir) -join ';'), 'User')
    $env:Path = "$env:Path;$InstallDir"
    Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use it everywhere."
  }

  Write-Host ''
  Write-Host 'Next steps:'
  Write-Host '  goaal start            open the Goaal app'
  Write-Host '  goaal connect claude   let Claude use your goals (also: cursor, codex)'
} finally {
  Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
}
