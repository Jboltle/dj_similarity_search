# DJLinkSync watcher for Windows.
# Runs in the background (started at logon by install-windows.ps1).
# Every few seconds it looks for drives that have DJLinkSync\usb-link-sync.mjs on them and runs a sync:
#   - when such a USB is plugged in (if VirtualDJ is closed; otherwise as soon as VirtualDJ closes)
#   - every time VirtualDJ closes while the USB is plugged in (so links you made in this session go to the USB)

$ErrorActionPreference = 'Continue'
$PollSeconds = 5
$Home_ = Join-Path $env:LOCALAPPDATA 'DJLinkSync'
$LogFile = Join-Path $Home_ 'watcher.log'
New-Item -ItemType Directory -Force -Path $Home_ | Out-Null

function Write-Log($msg) {
    $line = "{0} {1}" -f (Get-Date -Format 's'), $msg
    Add-Content -Path $LogFile -Value $line
    # keep the log small
    if ((Get-Item $LogFile).Length -gt 512KB) {
        Get-Content $LogFile -Tail 2000 | Set-Content "$LogFile.tmp"; Move-Item -Force "$LogFile.tmp" $LogFile
    }
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Information
$tray.Text = 'DJLinkSync'
$tray.Visible = $true
function Notify($title, $text) {
    $tray.BalloonTipTitle = $title
    $tray.BalloonTipText = $text
    $tray.ShowBalloonTip(5000)
}

function Get-Node {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

function Get-SyncDrives {
    Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue |
        Where-Object { $_.Root -and (Test-Path (Join-Path $_.Root 'DJLinkSync\usb-link-sync.mjs')) } |
        ForEach-Object { $_.Root }
}

function Test-VirtualDJ { [bool](Get-Process -Name 'virtualdj' -ErrorAction SilentlyContinue) }

function Invoke-Sync($root, $reason) {
    $node = Get-Node
    if (-not $node) { Write-Log 'Node.js not found; install Node 22.13+ from nodejs.org'; Notify 'DJLinkSync' 'Node.js is not installed.'; return }
    $script = Join-Path $root 'DJLinkSync\usb-link-sync.mjs'
    Write-Log "sync $root ($reason)"
    $out = & $node --no-warnings $script --usb $root 2>&1 | Out-String
    $code = $LASTEXITCODE
    Write-Log $out.Trim()
    if ($code -eq 0) {
        $summary = ($out -split "`n")[0] -replace '^\S+ \[[^\]]+\] ', ''
        Notify 'Linked tracks synced' $summary
    } elseif ($code -ne 3) {
        Notify 'DJLinkSync failed' 'See %LOCALAPPDATA%\DJLinkSync\watcher.log'
    }
}

Write-Log 'watcher started'
$known = @{}
$pending = @{}
$vdjWasRunning = Test-VirtualDJ

while ($true) {
    try {
        $drives = @(Get-SyncDrives)
        $vdjRunning = Test-VirtualDJ

        # forget drives that were unplugged
        foreach ($k in @($known.Keys)) { if ($drives -notcontains $k) { $known.Remove($k); $pending.Remove($k) } }

        # new drive plugged in
        foreach ($d in $drives) {
            if (-not $known.ContainsKey($d)) {
                $known[$d] = $true
                if ($vdjRunning) { $pending[$d] = $true; Write-Log "USB $d found; waiting for VirtualDJ to close" }
                else { Invoke-Sync $d 'USB plugged in' }
            }
        }

        # VirtualDJ just closed: give it a moment to finish writing extra.db, then sync
        if ($vdjWasRunning -and -not $vdjRunning) {
            Start-Sleep -Seconds 3
            foreach ($d in $drives) { Invoke-Sync $d 'VirtualDJ closed'; $pending.Remove($d) }
        }
        $vdjWasRunning = $vdjRunning
    } catch {
        Write-Log "error: $_"
    }
    Start-Sleep -Seconds $PollSeconds
}
