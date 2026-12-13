# Instala el agente en esta PC: dependencias + tarea programada que lo arranca al iniciar Windows
# y lo reinicia si se cae. Ejecutar como administrador desde la carpeta del agente:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js 22 o superior no está instalado (https://nodejs.org).' }
if ([int]((& $node --version).TrimStart('v').Split('.')[0]) -lt 22) { throw 'Se necesita Node.js 22 o superior.' }
if (-not (Test-Path "$dir\.env")) { throw 'Falta .env: copia .env.example a .env y complétalo.' }

Push-Location $dir
try {
  npm ci --omit=dev --no-audit --no-fund
  node src/printer/formatter.selfcheck.js
} finally { Pop-Location }

$name = 'AgenteImpresionComandas'
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$dir\agent.js`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
# Reinicio cada minuto si el proceso termina (sin red al arrancar, login fallido transitorio, etc.)
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host "Agente instalado y en ejecución. Logs en $dir\logs\. Detener: Stop-ScheduledTask $name"
