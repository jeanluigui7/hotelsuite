# RIZZOS Print Bridge - installer. Run in PowerShell AS ADMINISTRATOR from this folder:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Token "rpa_..." -Printer "EPSON TM-T20III Receipt"
# Registers a scheduled task that runs the bridge as SYSTEM at startup (before anyone logs in)
# and re-launches it within 1 minute if it ever stops. ASCII-only on purpose (PS 5.1).
param(
  [string]$Server = 'https://rizzoshospedaje.com',
  [string]$Token,
  [string]$Printer
)
$ErrorActionPreference = 'Stop'
$TaskName = 'RIZZOS Print Bridge'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Ejecute este instalador en PowerShell como Administrador.' }

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'Node.js no esta instalado. Instale la version LTS desde https://nodejs.org y vuelva a ejecutar.' }
$node = $nodeCmd.Source
$major = [int]((& $node -p 'process.versions.node.split(".")[0]').Trim())
if ($major -lt 18) { throw "Se requiere Node.js 18 o superior (instalado: $major)." }

$cfgPath = Join-Path $dir 'config.json'
$cfg = @{ server = $Server; token = ''; defaultPrinter = '' }
if (Test-Path $cfgPath) {
  $old = Get-Content $cfgPath -Raw | ConvertFrom-Json
  if ($old.server) { $cfg.server = $old.server }
  if ($old.token) { $cfg.token = $old.token }
  if ($old.defaultPrinter) { $cfg.defaultPrinter = $old.defaultPrinter }
}
if ($PSBoundParameters.ContainsKey('Server')) { $cfg.server = $Server }
if ($Token) { $cfg.token = $Token }
if ($Printer) { $cfg.defaultPrinter = $Printer }
if (-not $cfg.token) { throw 'Falta el token del puente: -Token "rpa_..." (se genera en Configuracion > Tickets > Impresion).' }
if ($cfg.defaultPrinter -and -not (Get-Printer -Name $cfg.defaultPrinter -ErrorAction SilentlyContinue)) {
  Write-Warning "La impresora '$($cfg.defaultPrinter)' no existe en este equipo. Impresoras disponibles:"
  Get-Printer | Select-Object Name, PortName, DriverName | Format-Table -AutoSize
}
$json = $cfg | ConvertTo-Json
[System.IO.File]::WriteAllText($cfgPath, $json, (New-Object System.Text.UTF8Encoding($false)))

# Only Administrators and SYSTEM may read the token.
icacls $cfgPath /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' | Out-Null

$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $dir 'rizzos-print-agent.js') + '"') -WorkingDirectory $dir
$atStartup = New-ScheduledTaskTrigger -AtStartup
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $atStartup, $watchdog -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host "Tarea '$TaskName' registrada. Verificando..." -ForegroundColor Cyan
Start-Sleep -Seconds 6
try {
  $st = Invoke-RestMethod -Uri 'http://127.0.0.1:17811/status' -TimeoutSec 5
  Write-Host ("Puente en ejecucion. Conectado al PMS: {0}. Ultimo error: {1}" -f $st.connected, $st.lastError) -ForegroundColor Green
} catch {
  Write-Warning "El puente aun no responde. Revise $dir\logs\agent.log"
}
