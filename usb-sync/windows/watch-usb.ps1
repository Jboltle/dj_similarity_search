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
    # Use the first node.exe that is new enough (22.13+); an older one earlier on PATH is skipped.
    $check = 'const[a,b]=process.versions.node.split(/[.]/).map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
    $candidates = @(Get-Command node -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    $candidates += @("$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")
    foreach ($p in ($candidates | Select-Object -Unique)) {
        if ($p -and (Test-Path $p)) {
            & $p -e $check 2>$null
            if ($LASTEXITCODE -eq 0) { return $p }
        }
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
    if (-not $node) { Write-Log 'Node.js 22.13+ not found'; Notify 'DJLinkSync failed' 'Node.js 22.13 or newer is needed. Run Setup-Windows.cmd on the USB again.'; return }
    $script = Join-Path $root 'DJLinkSync\usb-link-sync.mjs'
    Write-Log "sync $root ($reason)"
    $out = (& $node --no-warnings $script --usb $root 2>&1 | ForEach-Object { "$_" }) -join "`n"
    $code = $LASTEXITCODE
    Write-Log $out.Trim()
    if ($code -eq 0) {
        $summary = ($out -split "`n")[0] -replace '^\S+ \[[^\]]+\] ', ''
        Notify 'Linked tracks synced' $summary
    } elseif ($code -ne 3) {
        $reason = ($out -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 1)
        Notify 'DJLinkSync failed' $reason
    }
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\DJLinkSyncWatcher')
if (-not $mutex.WaitOne(0)) { exit 0 }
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
