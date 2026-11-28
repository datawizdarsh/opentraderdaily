# Registers a per-user Windows Scheduled Task that starts the OpenTraderDaily server
# hidden at logon and restarts it if it stops. No admin rights needed.
# Remove with:  Unregister-ScheduledTask -TaskName OpenTraderDaily -Confirm:$false
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node).Source
$cmd  = "Set-Location '$root'; & '$node' dashboard\server.mjs *>> dashboard\server.log"
$action   = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$cmd`"" -WorkingDirectory $root
$trigger  = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
            -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'OpenTraderDaily' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'OpenTraderDaily dashboard + TradingBot scheduler (http://127.0.0.1:4747)' -Force | Out-Null
Start-ScheduledTask -TaskName 'OpenTraderDaily'
"OpenTraderDaily task registered and started."
