<#
.SYNOPSIS
  Verifies PhotoSelect AI executable metadata, Authenticode signatures (when signed), and generates verified SHA-256 checksums.
#>
[CmdletBinding()]
param(
  [switch]$RequireSigned,
  [string]$OutputDir = 'dist-release'
)

$ErrorActionPreference = 'Stop'

function Find-SignToolOptional {
  $cmd = Get-Command 'signtool.exe' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path -LiteralPath $kitsRoot) {
    $candidates = Get-ChildItem -Path $kitsRoot -Filter 'signtool.exe' -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Sort-Object FullName -Descending
    if ($candidates -and $candidates.Count -gt 0) {
      return $candidates[0].FullName
    }
  }
  return $null
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tauriConf = Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
$expectedVersion = [string]$tauriConf.version
$expectedProduct = [string]$tauriConf.productName
$binaryBase = if ($tauriConf.mainBinaryName) { [string]$tauriConf.mainBinaryName } else { 'PhotoSelectAI' }

$exePath = Join-Path $repoRoot "src-tauri\target\release\$binaryBase.exe"
if (-not (Test-Path -LiteralPath $exePath)) {
  throw "Expected release binary not found: $exePath"
}

$verInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath)
Write-Host '=== Windows Executable Metadata ==='
Write-Host "File:             $exePath"
Write-Host "ProductName:      $($verInfo.ProductName)"
Write-Host "FileDescription:  $($verInfo.FileDescription)"
Write-Host "ProductVersion:   $($verInfo.ProductVersion)"
Write-Host "FileVersion:      $($verInfo.FileVersion)"
Write-Host "CompanyName:      $($verInfo.CompanyName)"
Write-Host "LegalCopyright:   $($verInfo.LegalCopyright)"
Write-Host "OriginalFilename: $($verInfo.OriginalFilename)"

if ($verInfo.ProductName -ne $expectedProduct) {
  throw "ProductName mismatch: expected '$expectedProduct', got '$($verInfo.ProductName)'"
}
if (-not $verInfo.ProductVersion.StartsWith($expectedVersion)) {
  throw "ProductVersion mismatch: expected prefix '$expectedVersion', got '$($verInfo.ProductVersion)'"
}

$nsisDir = Join-Path $repoRoot 'src-tauri\target\release\bundle\nsis'
$msiDir = Join-Path $repoRoot 'src-tauri\target\release\bundle\msi'

$installers = @()
if (Test-Path -LiteralPath $nsisDir) {
  $installers += Get-ChildItem -Path $nsisDir -Filter '*.exe' -File
}
if (Test-Path -LiteralPath $msiDir) {
  $installers += Get-ChildItem -Path $msiDir -Filter '*.msi' -File
}

if ($installers.Count -eq 0) {
  throw 'No Windows installer (.exe or .msi) found in src-tauri/target/release/bundle/.'
}

$outAbs = if ([System.IO.Path]::IsPathRooted($OutputDir)) {
  $OutputDir
} else {
  Join-Path $repoRoot $OutputDir
}
if (Test-Path -LiteralPath $outAbs) {
  Remove-Item -LiteralPath $outAbs -Recurse -Force
}
New-Item -ItemType Directory -Path $outAbs | Out-Null

$signTool = Find-SignToolOptional
$allTargets = @((Get-Item -LiteralPath $exePath)) + $installers
$signedCount = 0
$artifactRecords = @()
$checksumLines = @()

foreach ($file in $installers) {
  $dest = Join-Path $outAbs $file.Name
  Copy-Item -LiteralPath $file.FullName -Destination $dest -Force
}

Write-Host ''
Write-Host '=== Signature & Integrity Verification ==='
foreach ($target in $allTargets) {
  $sig = Get-AuthenticodeSignature -LiteralPath $target.FullName
  $isExeOrInstaller = $target.FullName -ne $exePath
  $sigStatus = [string]$sig.Status
  $signerSubject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }

  if ($sigStatus -eq 'Valid') {
    if ($signTool) {
      Write-Host "[signtool verify] $($target.Name)"
      & $signTool verify /pa /v $target.FullName
      if ($LASTEXITCODE -ne 0) {
        throw "signtool verify /pa /v failed for $($target.FullName)"
      }
    }
    $signedCount++
  } elseif ($RequireSigned) {
    throw "Signature invalid or missing for $($target.Name). Status: $sigStatus ($($sig.StatusMessage))"
  } else {
    Write-Host "[UNSIGNED] $($target.Name) (Authenticode status: $sigStatus)"
  }

  if ($isExeOrInstaller) {
    $copiedFile = Join-Path $outAbs $target.Name
    $hash = (Get-FileHash -LiteralPath $copiedFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $checksumLines += "$hash  $($target.Name)"
    $artifactRecords += [ordered]@{
      name = $target.Name
      type = $target.Extension.TrimStart('.').ToLowerInvariant()
      sizeBytes = $target.Length
      sha256 = $hash
      authenticodeStatus = $sigStatus
      signerSubject = $signerSubject
    }
  }
}

$checksumFile = Join-Path $outAbs 'SHA256SUMS.txt'
[System.IO.File]::WriteAllLines($checksumFile, $checksumLines, [System.Text.UTF8Encoding]::new($false))

# Immediately verify generated SHA256SUMS.txt against files in dist-release
foreach ($line in Get-Content -LiteralPath $checksumFile) {
  if ($line -match '^([0-9a-f]{64})\s+(.+)$') {
    $expectedHash = $matches[1]
    $fileName = $matches[2]
    $actualHash = (Get-FileHash -LiteralPath (Join-Path $outAbs $fileName) -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
      throw "Checksum self-verification failed for $fileName"
    }
  } else {
    throw "Malformed checksum line in SHA256SUMS.txt: $line"
  }
}

$overallSigningStatus = if ($signedCount -eq $allTargets.Count) { 'signed' } else { 'unsigned' }
$manifest = [ordered]@{
  productName = $expectedProduct
  version = $expectedVersion
  executable = "$binaryBase.exe"
  signingStatus = $overallSigningStatus
  checksumFile = 'SHA256SUMS.txt'
  builtAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  artifacts = $artifactRecords
}

$manifestPath = Join-Path $outAbs 'BUILD_MANIFEST.json'
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

Write-Host ''
Write-Host "Build verification complete. Signing status: $($overallSigningStatus.ToUpperInvariant())"
Write-Host "Output directory: $outAbs"
Get-Content -LiteralPath $checksumFile | ForEach-Object { Write-Host "  SHA256: $_" }
