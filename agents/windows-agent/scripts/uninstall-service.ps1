param(
  [string]$ServiceName = "NexusAgent"
)

sc.exe stop $ServiceName | Out-Null
sc.exe delete $ServiceName
exit $LASTEXITCODE
