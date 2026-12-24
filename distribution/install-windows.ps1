[CmdletBinding()]
param(
  [string]$InstallRoot = "$env:LOCALAPPDATALIONOS",
  [switch]$ModelsOnly,
  [switch]$AcceptUpstreamLicenses
)
$ErrorActionPreference = 'Stop'
$manifest = Get-Content (Join-Path $PSScriptRoot 'runtime-manifest.json') -Raw | ConvertFrom-Json
if (!$AcceptUpstreamLicenses) { throw 'Read the upstream model/runtime licenses and rerun with -AcceptUpstreamLicenses.' }
New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
function Get-Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Download-Checked($Item) {
  $target = Join-Path $InstallRoot $Item.path
  New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
  if (Test-Path $target) {
    $hash = Get-Sha256 $target
    if ($hash -eq $Item.sha256) { return }
    Remove-Item -Force $target
  }
  $temp = "$target.partial"
  Invoke-WebRequest -Uri $Item.url -OutFile $temp
  $hash = Get-Sha256 $temp
  if ($hash -ne $Item.sha256) { Remove-Item -Force $temp; throw "SHA256 mismatch for $($Item.id)" }
  Move-Item -Force $temp $target
}
if (!$ModelsOnly) {
  $asset = Invoke-RestMethod 'https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b13638'
  $release = $asset.assets | Where-Object name -eq 'llama-b13638-bin-win-vulkan-x64.zip'
  if (!$release) { throw 'llama.cpp release asset not found' }
  $zip = Join-Path $env:TEMP 'lion-llama-vulkan.zip'
  Invoke-WebRequest $release.browser_download_url -OutFile $zip
  if ($release.digest -and (Get-Sha256 $zip) -ne ($release.digest -replace '^sha256:','')) { throw 'llama.cpp digest mismatch' }
  Expand-Archive -Force $zip (Join-Path $InstallRoot 'runtime/local-stack/runtimes/llama-vision-vulkan')
  Remove-Item -Force $zip
}
foreach ($model in $manifest.models) { Download-Checked $model }
Write-Output "LION OS local components installed in $InstallRoot"
