# Installs the Nexus agent as a Windows service. Run in an elevated PowerShell.
#   .\install-service.ps1 -PairingCode NX-XXXX-XXXX-XXXX
# Pairing is skipped when -PairingCode is omitted (re-install over an existing pairing).
param(
  [string]$PairingCode,
  [string]$Server = "https://nexus.3-141-103-132.sslip.io",
  [string]$ServiceName = "NexusAgent",
  [string]$SourceDir = "$PSScriptRoot\..\publish",
  [string]$InstallDir = "$env:ProgramFiles\Nexus Agent"
)
$ErrorActionPreference = "Stop"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this from an elevated PowerShell (Run as administrator)."
}

if (Get-Service $ServiceName -ErrorAction SilentlyContinue) {
  Stop-Service $ServiceName -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Force $InstallDir | Out-Null
Copy-Item "$SourceDir\*" $InstallDir -Recurse -Force
$exe = Join-Path $InstallDir "Nexus.Agent.exe"

# credentials and the offline buffer: SYSTEM and Administrators only
$dataDir = Join-Path $env:ProgramData "NexusAgent"
New-Item -ItemType Directory -Force $dataDir | Out-Null
icacls $dataDir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null

if ($PairingCode) {
  & $exe --pair $PairingCode --server $Server
  if ($LASTEXITCODE -ne 0) { throw "Pairing failed (exit $LASTEXITCODE). Generate a new code and retry." }
}

if (-not (Get-Service $ServiceName -ErrorAction SilentlyContinue)) {
  sc.exe create $ServiceName binPath= "`"$exe`"" start= delayed-auto DisplayName= "Nexus Monitoring Agent" | Out-Null
  sc.exe description $ServiceName "Read-only hardware and process telemetry for Nexus." | Out-Null
  sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null
}
Start-Service $ServiceName
Get-Service $ServiceName | Format-Table -AutoSize Name, Status, StartType
