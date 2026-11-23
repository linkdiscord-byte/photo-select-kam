<#
.SYNOPSIS
  Signs a Windows executable or installer (.exe / .msi) using Authenticode SHA-256 + RFC 3161 timestamping.

.DESCRIPTION
  Reads signing credentials strictly from environment variables (never from files committed to git):
    - WINDOWS_CERTIFICATE (Base64-encoded PFX) + WINDOWS_CERTIFICATE_PASSWORD
    - OR WINDOWS_CERTIFICATE_PATH (path to local .pfx file) + WINDOWS_CERTIFICATE_PASSWORD
    - OR WINDOWS_CERTIFICATE_THUMBPRINT (SHA-1 thumbprint in Windows Certificate Store / HSM)
    - WINDOWS_TIMESTAMP_URL (optional, defaults to http://timestamp.digicert.com)
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$FilePath
)

$ErrorActionPreference = 'Stop'

function Find-SignTool {
  $cmd = Get-Command 'signtool.exe' -ErrorAction SilentlyContinue
  if ($cmd) {
    return $cmd.Source
  }

  $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path -LiteralPath $kitsRoot) {
    $candidates = Get-ChildItem -Path $kitsRoot -Filter 'signtool.exe' -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Sort-Object FullName -Descending
    if ($candidates -and $candidates.Count -gt 0) {
      return $candidates[0].FullName
    }
  }

  throw 'signtool.exe was not found. Install the Windows 10/11 SDK (Signing Tools for Desktop Apps).'
}

if (-not (Test-Path -LiteralPath $FilePath)) {
  throw "Target binary does not exist: $FilePath"
}

$resolvedTarget = (Resolve-Path -LiteralPath $FilePath).Path
$timestampUrl = if ([string]::IsNullOrWhiteSpace($env:WINDOWS_TIMESTAMP_URL)) {
  'http://timestamp.digicert.com'
} else {
  $env:WINDOWS_TIMESTAMP_URL.Trim()
}

$thumbprint = if ($env:WINDOWS_CERTIFICATE_THUMBPRINT) { $env:WINDOWS_CERTIFICATE_THUMBPRINT.Trim() } else { '' }
$pfxBase64 = if ($env:WINDOWS_CERTIFICATE) { $env:WINDOWS_CERTIFICATE.Trim() } else { '' }
$pfxPathEnv = if ($env:WINDOWS_CERTIFICATE_PATH) { $env:WINDOWS_CERTIFICATE_PATH.Trim() } else { '' }
$pfxPassword = if ($env:WINDOWS_CERTIFICATE_PASSWORD) { $env:WINDOWS_CERTIFICATE_PASSWORD } else { '' }

$hasThumbprint = -not [string]::IsNullOrWhiteSpace($thumbprint)
$hasPfxBase64 = -not [string]::IsNullOrWhiteSpace($pfxBase64)
$hasPfxPath = -not [string]::IsNullOrWhiteSpace($pfxPathEnv)

if (-not ($hasThumbprint -or $hasPfxBase64 -or $hasPfxPath)) {
  throw 'No code signing credentials configured in environment variables (WINDOWS_CERTIFICATE, WINDOWS_CERTIFICATE_PATH, or WINDOWS_CERTIFICATE_THUMBPRINT).'
}

$signTool = Find-SignTool
$tempPfxPath = $null

try {
  $signArgs = @('sign', '/fd', 'sha256', '/tr', $timestampUrl, '/td', 'sha256', '/d', 'PhotoSelect AI')

  if ($hasThumbprint) {
    $cleanThumb = ($thumbprint -replace '\s+', '')
    $signArgs += @('/sha1', $cleanThumb)
  } elseif ($hasPfxPath) {
    if (-not (Test-Path -LiteralPath $pfxPathEnv)) {
      throw "Configured WINDOWS_CERTIFICATE_PATH not found: $pfxPathEnv"
    }
    $signArgs += @('/f', $pfxPathEnv)
    if (-not [string]::IsNullOrEmpty($pfxPassword)) {
      $signArgs += @('/p', $pfxPassword)
    }
  } else {
    $tempBase = if (-not [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
      $env:RUNNER_TEMP
    } else {
      [System.IO.Path]::GetTempPath()
    }
    $tempPfxPath = Join-Path $tempBase ("photoselect_sign_" + [Guid]::NewGuid().ToString('N') + ".pfx")
    $bytes = [Convert]::FromBase64String($pfxBase64)
    [System.IO.File]::WriteAllBytes($tempPfxPath, $bytes)
    $signArgs += @('/f', $tempPfxPath)
    if (-not [string]::IsNullOrEmpty($pfxPassword)) {
      $signArgs += @('/p', $pfxPassword)
    }
  }

  $signArgs += $resolvedTarget

  $maxAttempts = 3
  $signed = $false
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    Write-Host "[sign-windows] Signing $(Split-Path -Leaf $resolvedTarget) (attempt $attempt/$maxAttempts, RFC 3161: $timestampUrl)..."
    & $signTool @signArgs
    if ($LASTEXITCODE -eq 0) {
      $signed = $true
      break
    }
    if ($attempt -lt $maxAttempts) {
      Write-Warning "signtool failed with exit code $LASTEXITCODE. Retrying in 3 seconds..."
      Start-Sleep -Seconds 3
    }
  }

  if (-not $signed) {
    throw "Authenticode signing failed for $resolvedTarget after $maxAttempts attempts."
  }
}
finally {
  if ($tempPfxPath -and (Test-Path -LiteralPath $tempPfxPath)) {
    Remove-Item -LiteralPath $tempPfxPath -Force -ErrorAction SilentlyContinue
  }
}
