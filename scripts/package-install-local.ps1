[CmdletBinding()]
param(
  [switch]$PackageOnly,
  [string]$ExistingInstallerPath,
  [string]$TargetInstallDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-Sha256([string]$Path) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $repoRoot
try {
  # A fresh package is a new release: raise the version first, then read it, so the
  # checks below compare against the version this build carries. (npm's own
  # prepackage bump is switched off for the packaging call further down.)
  if (!$ExistingInstallerPath) {
    & node (Join-Path $repoRoot 'scripts/bump-version.mjs')
    if ($LASTEXITCODE -ne 0) { throw "Version bump failed with exit code $LASTEXITCODE. No install was started." }
  }
  $package = Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'package.json') | ConvertFrom-Json
  $version = [string]$package.version
  if ($version -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$') {
    throw "package.json has an invalid release version: '$version'"
  }

  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $outputRelative = "release/local-install-$version-$stamp"
  $outputPath = Join-Path $repoRoot $outputRelative
  $installerPath = Join-Path $outputPath "Memex Desktop Setup $version.exe"

  $env:ELECTRON_CACHE = Join-Path $repoRoot '.electron-cache'
  $env:ELECTRON_BUILDER_CACHE = Join-Path $repoRoot '.cache\electron-builder'
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'

  Write-Host "Preparing Memex Desktop $version from $repoRoot"
  Write-Host 'The package includes the current checkout, including tracked and untracked changes.'
  $gitOutput = @(& git rev-parse HEAD 2>$null)
  $gitExit = $LASTEXITCODE
  $gitCommit = if ($gitExit -eq 0) { ($gitOutput -join '').Trim() } else { 'unknown' }
  $dirtyFiles = @(& git status --porcelain 2>$null)
  if ($LASTEXITCODE -ne 0) { $dirtyFiles = @('git status unavailable') }
  Write-Host "Source commit: $gitCommit; changed paths: $($dirtyFiles.Count)"

  if ($ExistingInstallerPath) {
    $installerPath = (Resolve-Path -LiteralPath $ExistingInstallerPath).Path
    $outputPath = Split-Path -Parent $installerPath
    Write-Host "Using the existing installer: $installerPath"
  } else {
    Write-Host "Packaging Memex Desktop $version"
    $npmArgs = @(
      'run', 'package', '--',
      "--config.directories.output=$outputRelative"
    )
    $env:MEMEX_NO_BUMP = '1'
    try { & npm @npmArgs } finally { Remove-Item Env:MEMEX_NO_BUMP -ErrorAction SilentlyContinue }
    if ($LASTEXITCODE -ne 0) { throw "Packaging failed with exit code $LASTEXITCODE. No install was started." }
  }

  $latestPath = Join-Path $outputPath 'latest.yml'
  if (!(Test-Path -LiteralPath $installerPath -PathType Leaf)) {
    throw "Packaging did not produce the expected installer: $installerPath"
  }
  if (!(Test-Path -LiteralPath $latestPath -PathType Leaf)) {
    throw "Packaging did not produce latest.yml: $latestPath"
  }
  $latestText = Get-Content -Raw -LiteralPath $latestPath
  if ($latestText -notmatch "(?m)^version:\s*['`"]?$([regex]::Escape($version))['`"]?\s*$") {
    throw "latest.yml does not identify the intended package version $version. No install was started."
  }
  $productVersion = [string](Get-Item -LiteralPath $installerPath).VersionInfo.ProductVersion
  if (!$productVersion.StartsWith($version, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Installer ProductVersion '$productVersion' does not match package.json version '$version'. No install was started."
  }

  $sha256 = Get-Sha256 $installerPath
  $buildRecord = [ordered]@{
    packageVersion = $version
    installerProductVersion = $productVersion
    sourceCommit = $gitCommit
    dirtyPaths = $dirtyFiles
    createdAt = (Get-Date).ToString('o')
    installer = [IO.Path]::GetFileName($installerPath)
    installerSha256 = $sha256
  }
  $recordPath = Join-Path $outputPath 'local-build.json'
  $buildRecord | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 -LiteralPath $recordPath
  Write-Host "Verified installer: $installerPath"
  Write-Host "SHA-256: $sha256"
  Write-Host "Build record: $recordPath"

  if ($PackageOnly) {
    Write-Host 'Package-only mode selected; the installed app was not touched.'
    return
  }

  $uninstallRoots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  $installedEntries = foreach ($root in $uninstallRoots) {
    Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object {
      $entry = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
      $displayNameProperty = $entry.PSObject.Properties['DisplayName']
      $displayName = if ($displayNameProperty) { [string]$displayNameProperty.Value } else { '' }
      if ($displayName -match '^Memex Desktop(?:\s|$)') {
        $versionProperty = $entry.PSObject.Properties['DisplayVersion']
        $locationProperty = $entry.PSObject.Properties['InstallLocation']
        $uninstallProperty = $entry.PSObject.Properties['UninstallString']
        [pscustomobject]@{
          Key = $_.PSPath
          Entry = $entry
          DisplayVersion = if ($versionProperty) { [string]$versionProperty.Value } else { '' }
          InstallLocation = if ($locationProperty) { [string]$locationProperty.Value } else { '' }
          UninstallString = if ($uninstallProperty) { [string]$uninstallProperty.Value } else { '' }
        }
      }
    }
  }

  $installDirectory = $null
  if ($installedEntries) {
    $entry = $installedEntries | Sort-Object {
      $versionText = $_.DisplayVersion -replace '[^0-9.].*$', ''
      $parsedVersion = [version]'0.0'
      if ([version]::TryParse($versionText, [ref]$parsedVersion)) { $parsedVersion } else { [version]'0.0' }
    } -Descending | Select-Object -First 1
    $uninstallString = $entry.UninstallString
    if ($uninstallString -match '^\s*"([^"]+\.exe)"') {
      $installDirectory = Split-Path -Parent $Matches[1]
    } elseif ($entry.InstallLocation) {
      $installDirectory = $entry.InstallLocation
    }
  }
  if (!$installDirectory) {
    $installDirectory = Join-Path $env:LOCALAPPDATA 'Programs\Memex Desktop'
    Write-Host "No existing install was registered; using the per-user default $installDirectory"
  }
  if ($TargetInstallDirectory) {
    $installDirectory = [IO.Path]::GetFullPath($TargetInstallDirectory)
    Write-Host "Using the requested install directory override: $installDirectory"
  }
  # NSIS requires /D= to be the final, unquoted argument. PowerShell's process
  # argument handling caused paths with spaces to be truncated at the first
  # space, so pass the Windows 8.3 alias where one exists and fail closed if it
  # does not.
  if (!('LocalPackageInstall.NativeMethods' -as [type])) {
    Add-Type -Namespace LocalPackageInstall -Name NativeMethods -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern uint GetShortPathName(string longPath, System.Text.StringBuilder shortPath, uint bufferLength); [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern uint GetLongPathName(string shortPath, System.Text.StringBuilder longPath, uint bufferLength);'
  }
  $displayInstallDirectory = $installDirectory
  if (Test-Path -LiteralPath $installDirectory -PathType Container) {
    $longBuffer = New-Object System.Text.StringBuilder 1024
    $longLength = [LocalPackageInstall.NativeMethods]::GetLongPathName($installDirectory, $longBuffer, 1024)
    if ($longLength -gt 0 -and $longLength -lt 1024) {
      $displayInstallDirectory = $longBuffer.ToString()
      $installDirectory = $displayInstallDirectory
    }
  }
  $installedExe = Join-Path $installDirectory 'Memex Desktop.exe'
  $shortBuffer = New-Object System.Text.StringBuilder 1024
  $shortLength = [LocalPackageInstall.NativeMethods]::GetShortPathName($installDirectory, $shortBuffer, 1024)
  if ($shortLength -eq 0 -or $shortLength -ge 1024) {
    throw "Could not resolve a safe NSIS path for '$installDirectory'. No install was started."
  }
  $nsisInstallDirectory = $shortBuffer.ToString()
  if ($nsisInstallDirectory -match '\s') {
    throw "Windows did not provide a space-free short path for '$installDirectory'. No install was started."
  }

  $answer = Read-Host "Install version $version into '$displayInstallDirectory'? Memex will close first. Type Y to continue"
  if ($answer -notin @('Y', 'y', 'YES', 'yes')) {
    Write-Host 'Install cancelled. The verified package remains available.'
    return
  }

  $running = @(Get-Process -Name 'Memex Desktop' -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and ([IO.Path]::GetFullPath($_.Path) -ieq [IO.Path]::GetFullPath($installedExe)) } catch { $false }
  })
  foreach ($process in $running) {
    if (!$process.CloseMainWindow()) {
      throw "Could not close Memex process $($process.Id) gracefully. Close it manually; the installer was not started."
    }
  }
  $closeDeadline = (Get-Date).AddSeconds(30)
  while ($running | Where-Object { Get-Process -Id $_.Id -ErrorAction SilentlyContinue }) {
    if ((Get-Date) -ge $closeDeadline) {
      throw 'Memex did not close within 30 seconds. The installer was not started.'
    }
    Start-Sleep -Milliseconds 500
  }

  Write-Host 'Starting the verified NSIS installer. Windows may request elevation for an existing all-users installation.'
  $installerProcess = Start-Process -FilePath $installerPath -ArgumentList "/S /D=$nsisInstallDirectory" -Wait -PassThru
  if ($installerProcess.ExitCode -ne 0) { throw "Installer exited with code $($installerProcess.ExitCode)." }

  $installedAsar = Join-Path $installDirectory 'resources\app.asar'
  $packagedAsar = Join-Path $outputPath 'win-unpacked\resources\app.asar'
  if (!(Test-Path -LiteralPath $installedExe -PathType Leaf) -or !(Test-Path -LiteralPath $installedAsar -PathType Leaf)) {
    throw "Installer exited successfully, but the expected app files are missing under '$installDirectory'."
  }
  if (!(Test-Path -LiteralPath $packagedAsar -PathType Leaf)) {
    throw "Cannot verify the installed app bundle because the package's unpacked app.asar is missing: $packagedAsar"
  }

  $actualAsarHash = Get-Sha256 $installedAsar
  $expectedAsarHash = Get-Sha256 $packagedAsar
  if ($actualAsarHash -ne $expectedAsarHash) {
    throw "Installed app.asar does not match the packaged build. Expected $expectedAsarHash; found $actualAsarHash."
  }

  $actualVersion = $null
  foreach ($root in $uninstallRoots) {
    foreach ($key in (Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
      $registeredApp = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
      if (!$registeredApp) { continue }
      $nameProperty = $registeredApp.PSObject.Properties['DisplayName']
      $versionProperty = $registeredApp.PSObject.Properties['DisplayVersion']
      if ($nameProperty -and $versionProperty -and [string]$nameProperty.Value -eq "Memex Desktop $version") {
        $actualVersion = [string]$versionProperty.Value
        break
      }
    }
    if ($actualVersion) { break }
  }
  if ($actualVersion -ne $version) {
    throw "Installed registry version '$actualVersion' does not match expected version '$version'."
  }
  $executableVersion = [string](Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion

  $buildRecord.installedExecutable = $installedExe
  $buildRecord.installedProductVersion = $actualVersion
  $buildRecord.installedExecutableProductVersion = $executableVersion
  $buildRecord.installedAppAsarSha256 = $actualAsarHash
  $buildRecord.installedAt = (Get-Date).ToString('o')
  $buildRecord | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 -LiteralPath $recordPath
  Write-Host "Installed and verified Memex Desktop $actualVersion at $installedExe"
  Write-Host "Installed app.asar SHA-256 matches packaged build: $actualAsarHash"
} finally {
  Pop-Location
}
