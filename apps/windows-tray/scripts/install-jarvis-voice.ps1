# Installs the Jarvis voice for the Nexus desktop app into %LOCALAPPDATA%\Nexus\voice.
#   Piper 2023.11.14-2 (github.com/rhasspy/piper, MIT) and the community "jarvis" medium voice
#   (huggingface.co/jgkawell/jarvis, MIT). Nothing is installed unless every file matches its pinned SHA-256;
#   the app checks the same hashes again before it runs piper.exe.
$ErrorActionPreference = "Stop"

$PiperZipUrl = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip"
$PiperZipSha = "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea"
$ModelBase   = "https://huggingface.co/jgkawell/jarvis/resolve/main/en/en_GB/jarvis/medium"
$ModelSha    = "3f6534bd4050931b4c7d16ef777bafa2d90eb1e7baa8af9358623ffe609506da"
$PiperExeSha = "96f3da3811151580073e40bb4dd20eb0fb8115f5f5f76e2fb54282b3edfa5c1f"

$target = Join-Path $env:LOCALAPPDATA "Nexus\voice"
$work = Join-Path ([System.IO.Path]::GetTempPath()) ("nexus-voice-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force $work | Out-Null

function Assert-Sha($path, $expected) {
    $actual = (Get-FileHash -Algorithm SHA256 $path).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Hash mismatch for $(Split-Path $path -Leaf): got $actual" }
}

try {
    Write-Host "Downloading Piper..."
    Invoke-WebRequest $PiperZipUrl -OutFile "$work\piper.zip" -UseBasicParsing
    Assert-Sha "$work\piper.zip" $PiperZipSha
    Expand-Archive "$work\piper.zip" -DestinationPath "$work\unzip"
    Assert-Sha "$work\unzip\piper\piper.exe" $PiperExeSha

    Write-Host "Downloading the Jarvis voice (63 MB)..."
    Invoke-WebRequest "$ModelBase/jarvis-medium.onnx" -OutFile "$work\jarvis.onnx" -UseBasicParsing
    Invoke-WebRequest "$ModelBase/jarvis-medium.onnx.json" -OutFile "$work\jarvis.onnx.json" -UseBasicParsing
    Assert-Sha "$work\jarvis.onnx" $ModelSha

    if (Test-Path $target) { Remove-Item -Recurse -Force $target }
    New-Item -ItemType Directory -Force $target | Out-Null
    Move-Item "$work\unzip\piper" "$target\piper"
    Move-Item "$work\jarvis.onnx" "$target\jarvis.onnx"
    Move-Item "$work\jarvis.onnx.json" "$target\jarvis.onnx.json"
    Write-Host "Jarvis voice installed in $target. Restart Nexus to use it."
}
finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
