param(
  [string]$ServiceName = "NexusAgent",
  [string]$BinaryPath = "$PSScriptRoot\..\publish\Nexus.Agent.exe"
)

$resolved = Resolve-Path $BinaryPath -ErrorAction Stop
sc.exe create $ServiceName binPath= "`"$($resolved.Path)`"" start= delayed-auto DisplayName= "Nexus Monitoring Agent"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
sc.exe description $ServiceName "Lightweight read-only hardware and process telemetry agent for Nexus."
sc.exe start $ServiceName
exit $LASTEXITCODE
