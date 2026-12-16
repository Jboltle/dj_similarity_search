# Installs the DJLinkSync watcher on this Windows computer (no admin needed).
# Run from the USB:  right-click > Run with PowerShell
#   or: powershell -ExecutionPolicy Bypass -File E:\DJLinkSync\windows\install-windows.ps1

$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:LOCALAPPDATA 'DJLinkSync'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'watch-usb.ps1') $dest
Copy-Item -Force (Join-Path $PSScriptRoot 'start-hidden.vbs') $dest

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Warning 'Node.js was not found. Install Node 22.13 or newer from https://nodejs.org, then plug the USB in again.'
}

$taskName = 'DJLinkSync USB watcher'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$dest\start-hidden.vbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

Write-Host "Installed. The watcher is running now and will start every time you log in."
Write-Host "Log: $dest\watcher.log"
Write-Host "To remove: Unregister-ScheduledTask -TaskName '$taskName' -Confirm:`$false"
