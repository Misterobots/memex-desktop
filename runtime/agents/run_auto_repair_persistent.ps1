# Persistent launcher for the auto-repair daemon.
# Invoked by the AutoRepairDaemon Startup-folder entry at logon. Sets the queue Redis
# (the queue Redis, where maintenance_router pushes the
# maintenance:system_alert queue) then hands off to the existing launcher, which
# guards against double-starts via the PID file.
if (-not $env:REDIS_HOST) { Write-Error 'Set REDIS_HOST to the machine that runs the maintenance queue.'; exit 1 }
$env:REDIS_PORT = '6379'
$env:AUTO_REPAIR_REDIS_SUBSCRIBER = 'true'
& (Join-Path $PSScriptRoot 'launch_auto_repair.ps1')
