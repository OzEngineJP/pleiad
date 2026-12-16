param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$app = Join-Path $OutputDirectory 'win-unpacked/resources/app'
foreach ($name in 'LICENSE','NOTICE','desktop/LICENSE-speech.txt') {
  $source = Join-Path $PSScriptRoot "../$name"
  if ((Get-FileHash -LiteralPath (Join-Path $app $name)).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
    throw "Missing or changed $name"
  }
}
$file = Get-Item -LiteralPath (Join-Path $app 'bin/speech.exe')
$manifest = Get-Content -LiteralPath (Join-Path $app 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$entry = $manifest.files.'bin/speech.exe'
if ($entry.size -ne $file.Length -or $entry.sha256 -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
  throw 'speech.exe changed after manifest generation'
}
if ($env:PLEIAD_WINDOWS_SIGNING -ne 'none' -and !(Get-AuthenticodeSignature -LiteralPath $file.FullName).TimeStamperCertificate) {
  throw 'Missing timestamp on speech.exe'
}
# The caller checks the publisher or NotSigned alongside the app and installer.
$file
