param([string]$OutputDirectory = 'dist-desktop', [string]$CertificateManifest = $env:PLY_EVALUATION_MANIFEST)
$ErrorActionPreference = 'Stop'
# PLY_WINDOWS_SIGNING=none builds unsigned. Anything else signs with the self-signed evaluation certificate.
$unsigned = $env:PLY_WINDOWS_SIGNING -eq 'none'
if (!$unsigned) {
  if (!$CertificateManifest) { $CertificateManifest = Join-Path $env:LOCALAPPDATA 'Ply/signing/evaluation/certificate.json' }
  $manifest = Get-Content -LiteralPath $CertificateManifest -Raw | ConvertFrom-Json
  $certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$($manifest.thumbprint)"
  if (!$certificate.HasPrivateKey -or $certificate.NotAfter -le (Get-Date)) { throw 'No valid evaluation signing key.' }
  $env:PLY_WINDOWS_SIGNING = 'store'
  $env:PLY_WIN_PUBLISHER = $manifest.publisher
  $env:PLY_WIN_CERTIFICATE_SHA1 = $manifest.thumbprint
}
# Update feed baked into the app. Upload destination (GH_REPO) is chosen separately by publish-evaluation.ps1.
if (!$env:PLY_RELEASE_REPOSITORY) { $env:PLY_RELEASE_REPOSITORY = 'OzEngineJP/pleiad' }
$prepared = $false
$reason = 'not eligible'
if ($unsigned -and $env:CHECK_WINDOWS_BETA -eq 'true' -and $OutputDirectory -eq 'dist-desktop') {
  $reason = 'mismatch'
  try {
    $result = & node.exe scripts/windows-beta.mjs accept 2>$null
    if ($LASTEXITCODE -eq 0 -and $result -is [string]) {
      switch -CaseSensitive ($result) {
        'Verified unsigned Windows beta' { $prepared = $true }
        'not eligible' { $reason = 'not eligible' }
        'no candidate' { $reason = 'no candidate' }
        'not ready' { $reason = 'not ready' }
      }
    }
  } catch { $reason = 'mismatch' }
}
if ($prepared) {
  Write-Output 'Using verified unsigned Windows beta installers.'
} else {
  if ($env:RELEASE_MODE) { Write-Output "Windows beta prebuild skipped: $reason" }
  & npm.cmd run desktop:dist -- --config electron-builder.release.cjs --win --x64 --publish never "--config.directories.output=$OutputDirectory"
  if ($LASTEXITCODE -ne 0) { throw 'Evaluation build failed.' }
}
$artifacts = @((Get-ChildItem -LiteralPath $OutputDirectory -Filter '*.exe')) + @((Get-ChildItem -LiteralPath $OutputDirectory -Recurse -Filter 'Pleiad.exe'))
if ($artifacts.Count -lt 2) { throw 'Missing installer or packaged executable.' }
$artifacts += & "$PSScriptRoot/verify-speech.ps1" $OutputDirectory
foreach ($artifact in $artifacts) {
  $signature = Get-AuthenticodeSignature -LiteralPath $artifact.FullName
  if ($unsigned) {
    if ($signature.Status -ne 'NotSigned') { throw "Unexpected signature on an unsigned build: $($artifact.Name) ($($signature.Status))" }
  } elseif ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $manifest.thumbprint) { throw "Unexpected signature: $($artifact.Name)" }
}
if ($unsigned) {
  Write-Output 'Evaluation installer and executable are unsigned as configured.'
  return
}
Copy-Item -LiteralPath $manifest.publicCertificate -Destination (Join-Path $OutputDirectory 'Pleiad-Evaluation.cer')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'evaluation-certificate.ps1') -Destination (Join-Path $OutputDirectory 'evaluation-certificate.ps1')
[ordered]@{ publisher = $manifest.publisher; thumbprint = $manifest.thumbprint; expires = $manifest.expires; publicCertificate = 'Pleiad-Evaluation.cer'; privateKeyIncluded = $false } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputDirectory 'SIGNING-INFO.json') -Encoding UTF8
Write-Output 'Evaluation installer and executable signatures verified.'
