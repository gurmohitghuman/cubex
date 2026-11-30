# Runs `cubex update` for Settings' "Update now" (server/src/lib/self-update.ts) outside Cubex's own process tree:
# the update stops Cubex first, and `cubex stop` ends Cubex's whole tree (taskkill /t). Copied to the install folder
# before it starts, so the update moving the app folder can't touch it. With -Start it only starts itself: as a
# one-time scheduled task when this user can have tasks, else through this launcher, which exits at once. Then it
# holds update.lock with its pid, writes the update's output to update.log and, once it ends, update-status.json:
# the update's exit code, the versions it went from and to, and its last lines then (log). -Task: the one-time task
# it runs as, which it removes as it ends (bin/cubex-service.ps1's Remove-UpdateTask removes one left behind).
param([string]$CubexHome, [string]$From, [string]$To, [switch]$Start, [string]$Task)
$ErrorActionPreference = 'Stop'
$self = $MyInvocation.MyCommand.Path
# Windows PowerShell by its full path: a bare name is looked up in the working folder (the install folder) first.
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$run = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$self`" -CubexHome `"$CubexHome`" " +
  "-From `"$From`" -To `"$To`""
if ($Start) {
  # A logon task needs a desktop session, as bin/cubex-service.ps1's Test-TaskSupport says.
  $tasks = (Get-Process -Id $PID).SessionId -ne 0 -and
    [bool](Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue)
  if ($tasks) {
    $name = "Cubex-update-$([Environment]::UserName -replace '[\\/:*?"<>|]', '_')"
    $action = New-ScheduledTaskAction -Execute $ps -Argument "$run -Task `"$name`"" -WorkingDirectory $CubexHome
    # As Cubex's own task (bin/cubex-service.ps1): no time limit, runs on battery, one copy, normal priority. The
    # defaults wait for mains power, and stop the task when the computer is unplugged, midway through the update.
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries `
      -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -Priority 5
    Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $name -TaskPath '\'
  } else {
    Start-Process -FilePath $ps -ArgumentList $run -WorkingDirectory $CubexHome -WindowStyle Hidden
  }
  exit 0
}
Set-Location $CubexHome
$lock = Join-Path $CubexHome 'update.lock'
Set-Content -Path $lock -Value $PID -Encoding ascii
$log = Join-Path $CubexHome 'update.log'
$code = 1
$tail = ''
try {
  # The update's output goes straight into update.log through cmd's redirect, as UTF-8 (code page 65001), each line
  # as it comes so the page can show it. Not a PowerShell pipe: Cubex, started by the update, keeps the update's
  # output handle, and a pipe was cut short when the update ended, losing the installer's last lines (its error);
  # *> also writes UTF-16. Paths go in as %NAME%, which cmd expands once (a % in a folder name stays text).
  $env:CUBEX_UPDATE_PS = $ps
  $env:CUBEX_UPDATE_CLI = Join-Path $CubexHome 'app\bin\cubex.ps1'
  $env:CUBEX_UPDATE_LOG = $log
  $psi = New-Object Diagnostics.ProcessStartInfo (Join-Path $env:SystemRoot 'System32\cmd.exe'), ('/d /v:off /s /c ' +
    '"chcp 65001 >nul & "%CUBEX_UPDATE_PS%" -NoProfile -ExecutionPolicy Bypass -File "%CUBEX_UPDATE_CLI%" update ' +
    '>"%CUBEX_UPDATE_LOG%" 2>&1"')
  $psi.UseShellExecute = $false
  $psi.WorkingDirectory = $CubexHome
  $p = [Diagnostics.Process]::Start($psi)
  # The lock touched every CUBEX_UPDATE_BEAT_S seconds (20) while the update runs: one left untouched for two minutes
  # is an updater gone (server/src/lib/self-update-lock.ts), whatever program its pid belongs to by then.
  $beat = if ($env:CUBEX_UPDATE_BEAT_S) { [int]$env:CUBEX_UPDATE_BEAT_S } else { 20 }
  while (-not $p.WaitForExit($beat * 1000)) {
    try { (Get-Item -LiteralPath $lock).LastWriteTime = Get-Date } catch { }
  }
  $p.WaitForExit()
  $code = $p.ExitCode
  # Its last lines as the update ended: Cubex, started by it, may go on writing to update.log.
  $tail = (Get-Content -LiteralPath $log -Tail 40 -Encoding UTF8 -ErrorAction SilentlyContinue) -join "`n"
} finally {
  $status = [ordered]@{ code = $code; from = $From; to = $To; ended_at = (Get-Date).ToUniversalTime().ToString('o')
    log = $tail }
  $next = Join-Path $CubexHome 'update-status.json.next'
  # UTF-8, so the update's lines keep their accents and check marks (Windows PowerShell adds a byte order mark, which
  # the server skips).
  $status | ConvertTo-Json -Compress | Set-Content -Path $next -Encoding UTF8
  Move-Item -Force $next (Join-Path $CubexHome 'update-status.json')
  Remove-Item $lock -ErrorAction SilentlyContinue
  # Last, with nothing left to do: the one-time task this update ran as.
  if ($Task) { Unregister-ScheduledTask -TaskName $Task -TaskPath '\' -Confirm:$false -ErrorAction SilentlyContinue }
}
