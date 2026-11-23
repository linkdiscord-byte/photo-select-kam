<#
.SYNOPSIS
  Builds PhotoSelect AI Windows installers (.exe NSIS + .msi WiX), signs binaries when credentials exist, and generates SHA-256 checksums.
#>
[CmdletBinding()]
param(
  [switch]$SkipFrontendBuild,
  [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $repoRoot
$tempConfigPath = $null

try {
  $hasCert = (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE)) -or
             (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE_PATH)) -or
             (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE_THUMBPRINT))

  if ($RequireSigned -and -not $hasCert) {
    throw 'RequireSigned was requested, but no signing environment variables (WINDOWS_CERTIFICATE, WINDOWS_CERTIFICATE_PATH, or WINDOWS_CERTIFICATE_THUMBPRINT) are set.'
  }

  if (-not $SkipFrontendBuild) {
    Write-Host '=== Running TypeScript lint & Vite production build ==='
    npm run lint
    if ($LASTEXITCODE -ne 0) { throw "npm run lint failed with exit code $LASTEXITCODE" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE" }
  }

  if ($hasCert) {
    Write-Host '=== Code signing credentials detected: building SIGNED Windows installers ==='
    $signScript = (Resolve-Path (Join-Path $PSScriptRoot 'sign-windows.ps1')).Path
    $overrideConfig = [ordered]@{
      bundle = [ordered]@{
        windows = [ordered]@{
          signCommand = [ordered]@{
            cmd = 'powershell'
            args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $signScript, '-FilePath', '%1')
          }
        }
      }
    }
    $tempBase = if (-not [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
      $env:RUNNER_TEMP
    } else {
      [System.IO.Path]::GetTempPath()
    }
    $tempConfigPath = Join-Path $tempBase ("tauri-sign-override-" + [Guid]::NewGuid().ToString('N') + ".json")
    $overrideConfig | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $tempConfigPath -Encoding UTF8

    npm run tauri -- build --ci --config $tempConfigPath
    if ($LASTEXITCODE -ne 0) { throw "Tauri signed build failed with exit code $LASTEXITCODE" }

    & (Join-Path $PSScriptRoot 'verify-windows-build.ps1') -RequireSigned
    if ($LASTEXITCODE -ne 0) { throw "Signed build verification failed with exit code $LASTEXITCODE" }
  } else {
    Write-Host '=== No code signing certificate configured: building UNSIGNED Windows installers ==='
    npm run tauri -- build --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri unsigned build failed with exit code $LASTEXITCODE" }

    & (Join-Path $PSScriptRoot 'verify-windows-build.ps1')
    if ($LASTEXITCODE -ne 0) { throw "Unsigned build verification failed with exit code $LASTEXITCODE" }
  }
}
finally {
  if ($tempConfigPath -and (Test-Path -LiteralPath $tempConfigPath)) {
    Remove-Item -LiteralPath $tempConfigPath -Force -ErrorAction SilentlyContinue
  }
  Pop-Location
}
