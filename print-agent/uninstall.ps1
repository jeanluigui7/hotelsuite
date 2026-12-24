# RIZZOS Print Bridge - removes the scheduled task and stops the bridge. Run AS ADMINISTRATOR.
$ErrorActionPreference = 'Stop'
$TaskName = 'RIZZOS Print Bridge'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Tarea '$TaskName' eliminada." -ForegroundColor Green
} else {
  Write-Host "La tarea '$TaskName' no estaba instalada."
}
