<#
.SYNOPSIS
  Copies TallyPrime's payroll and books into Pat Michaels OS. Runs on the Windows PC where TallyPrime is open.

.DESCRIPTION
  Every 30 minutes it asks the app which reports are due, asks TallyPrime for them (http://localhost:9000 by default)
  and uploads each report to the app over HTTPS, gzipped, as soon as TallyPrime has answered. The app keeps track of
  what has been copied, so a run that stops part-way (the PC shut down, TallyPrime closed, time up) carries on from
  where it stopped at the next run. The first runs copy the history (April of last financial year onwards) a month at a
  time; after that each run asks only for what's due.

  It only ever reads from TallyPrime: it refuses any request that isn't an export. Nothing is installed and no port is
  opened; the PC only makes outgoing connections. Works with Windows PowerShell 5.1 (Windows 10 and 11).

  First time, or to update the scheduled task (asks for the app address and the sync token):
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Setup
  Sync now, showing its progress:
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1
  The schedule, the last run and the end of the log:
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Status
  Stop syncing and forget the token:
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Uninstall

  The token is saved encrypted for this Windows user only (Windows DPAPI). Activity is logged to tally-sync.log next
  to this file: report names, sizes, times and the app's replies. Never the token, salaries or amounts.
#>
[CmdletBinding()]
param(
  [switch]$Setup,
  [switch]$Uninstall,
  [switch]$Status,
  # Only to run a second copy side by side (for example in a test); kept in the settings at -Setup.
  [string]$TaskName = "Pat Michaels OS - TallyPrime sync"
)

$ErrorActionPreference = "Stop"
$TaskNameGiven = $PSBoundParameters.ContainsKey("TaskName")
$Version = "2.0"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $Here "tally-sync.config.json"
$LogPath = Join-Path $Here "tally-sync.log"
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$Clock = [System.Diagnostics.Stopwatch]::StartNew()
$script:ExitCode = 0

# ---- The log: created first thing, so there is always a trace of a run ---------------------------------------------

function Format-Elapsed([TimeSpan]$Span) {
  return "{0}:{1:00}:{2:00}" -f [int][Math]::Floor($Span.TotalHours), $Span.Minutes, $Span.Seconds
}

function Format-Size([double]$Bytes) {
  if ($Bytes -ge 1MB) { return "{0:0.0} MB" -f ($Bytes / 1MB) }
  if ($Bytes -ge 1KB) { return "{0:0} KB" -f ($Bytes / 1KB) }
  return "{0:0} bytes" -f $Bytes
}

function Write-Log([string]$Message, [string]$Color = "Gray", [switch]$ConsoleOnly) {
  $line = "{0}  [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), (Format-Elapsed $Clock.Elapsed), $Message
  Write-Host $line -ForegroundColor $Color
  if ($ConsoleOnly) { return }
  # Another run may be writing its one line ("already running") at the same moment: try again briefly.
  for ($try = 1; $try -le 3; $try++) {
    try { [System.IO.File]::AppendAllText($LogPath, $line + "`r`n", $Utf8); return } catch { Start-Sleep -Milliseconds 200 }
  }
  Write-Host "  (couldn't write to $LogPath)" -ForegroundColor DarkYellow
}

function Start-Log {
  try {
    # One old log is kept: tally-sync.log.1.
    if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 2MB) { Move-Item -Path $LogPath -Destination "$LogPath.1" -Force }
    if (-not (Test-Path $LogPath)) { [System.IO.File]::WriteAllText($LogPath, "", $Utf8) }
  } catch {
    Write-Host "Can't write the log at $LogPath ($($_.Exception.Message)). Put this script in a folder of its own that you can write to, e.g. C:\PatMichaelsOS." -ForegroundColor Yellow
  }
}

# ---- Settings ------------------------------------------------------------------------------------------------------

function Assert-AppUrl([string]$Url) {
  $u = $null
  if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$u)) { throw "The app address '$Url' isn't a web address" }
  if ($u.Scheme -eq "https") { return }
  # Plain http only for a test server on this very PC: the token must never cross a network unencrypted.
  if ($u.Scheme -eq "http" -and $u.IsLoopback) { return }
  throw "The app address must start with https:// (the sync token is never sent unencrypted)"
}

function Assert-TallyUrl([string]$Url) {
  $u = $null
  if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$u) -or $u.Scheme -ne "http") { throw "TallyPrime's address should look like http://localhost:9000" }
  if ($u.IsLoopback) { return }
  $ip = $null
  if ([System.Net.IPAddress]::TryParse($u.Host, [ref]$ip)) {
    $b = $ip.GetAddressBytes()
    if ($b.Length -eq 4 -and ($b[0] -eq 10 -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))) { return }
  } elseif ($u.Host -notmatch "\.") {
    return # a PC on the office network, by its name
  }
  throw "TallyPrime must be on this PC or the office network (localhost, a 10.x, 172.16-31.x or 192.168.x address, or a PC name): its port 9000 must never be reachable from the internet"
}

function Read-Config {
  if (-not (Test-Path $ConfigPath)) { throw "Not set up yet. Run: powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Setup" }
  $c = Get-Content -Raw -Path $ConfigPath -Encoding UTF8 | ConvertFrom-Json
  try { $secure = ConvertTo-SecureString $c.token }
  catch { throw "The saved token can't be read by $env:USERNAME (it is encrypted for the Windows user who ran -Setup). Run -Setup again as this user." }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $task = $TaskName
  if ($c.PSObject.Properties["taskName"] -and $c.taskName) { $task = [string]$c.taskName }
  $appUrl = ([string]$c.appUrl).TrimEnd("/")
  $tallyUrl = ([string]$c.tallyUrl).TrimEnd("/")
  Assert-AppUrl $appUrl
  Assert-TallyUrl $tallyUrl
  # TallyPrime listens on IPv4: "localhost" would try IPv6 first, which costs about 2 seconds a request.
  $endpoint = New-Object System.UriBuilder($tallyUrl)
  if ($endpoint.Host -eq "localhost") { $endpoint.Host = "127.0.0.1" }
  return [pscustomobject]@{ AppUrl = $appUrl; TallyUrl = $tallyUrl; TallyEndpoint = $endpoint.Uri.AbsoluteUri; Token = $token; TaskName = $task }
}

# ---- Talking to TallyPrime (read-only) and to the app --------------------------------------------------------------

# Read-only, whatever the app asks for: a plain export, with no import, action, alteration or TDL function in it.
function Assert-ReadOnly([string]$Body) {
  $export = $Body -match "<TALLYREQUEST>\s*Export"
  $writes = $Body -match "<TALLYREQUEST>\s*(Import|Execute)" -or $Body -match "<IMPORTDATA" -or $Body -match "\bACTION\s*=" -or $Body -match "<ACTION\b" -or $Body -match "<FUNCTION\b" -or $Body -match 'ISMODIFY\s*=\s*"?Yes'
  if (-not $export -or $writes) { throw "Refused a request that isn't a plain export (this program only reads from TallyPrime)" }
}

# Tally answers in UTF-8 or UTF-16 depending on version and settings.
function ConvertFrom-TallyBytes([byte[]]$Raw) {
  if ($Raw.Length -ge 2 -and $Raw[0] -eq 0xFF -and $Raw[1] -eq 0xFE) { return [Text.Encoding]::Unicode.GetString($Raw, 2, $Raw.Length - 2) }
  if ($Raw.Length -ge 3 -and $Raw[0] -eq 0xEF -and $Raw[1] -eq 0xBB -and $Raw[2] -eq 0xBF) { return [Text.Encoding]::UTF8.GetString($Raw, 3, $Raw.Length - 3) }
  if ($Raw.Length -ge 2 -and $Raw[1] -eq 0) { return [Text.Encoding]::Unicode.GetString($Raw) }
  return [Text.Encoding]::UTF8.GetString($Raw)
}

function Find-WebException($Exception) {
  $e = $Exception
  while ($e -and -not ($e -is [System.Net.WebException])) { $e = $e.InnerException }
  return $e
}

# What went wrong, from the network's own message ("An error occurred while sending the request" says nothing).
function Get-ErrorText($Exception) {
  $we = Find-WebException $Exception
  if ($we) { return $we.Message }
  $e = $Exception
  while ($e.InnerException) { $e = $e.InnerException }
  return $e.Message
}

# One HttpClient per request. Its requests start on another thread (HttpWebRequest's own "asynchronous" calls block
# in Windows PowerShell), so a run can show it's alive while TallyPrime works and stop a request that takes too long.
function New-HttpClient([int]$TimeoutSec, [bool]$Direct) {
  $handler = New-Object System.Net.Http.HttpClientHandler
  # A redirect could take the token somewhere else: addresses must be exact.
  $handler.AllowAutoRedirect = $false
  if ($Direct) { $handler.UseProxy = $false }
  $client = New-Object System.Net.Http.HttpClient($handler)
  # Wait-Http stops a request first; this only backs it up.
  $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSec + 60)
  return $client
}

# Waits for a request, saying it's still going: on screen every 15 seconds, in the log once a minute (so a slow report
# shows it isn't stuck). Stops it after $TimeoutSec. Returns @{ Response }, @{ TimedOut } or @{ Error }.
function Wait-Http($Client, $Task, [int]$TimeoutSec, [string]$Prefix, [string]$Doing) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $nextNote = 15
  $nextLog = 60
  while ($true) {
    $done = $false
    try { $done = $Task.Wait(1000) } catch { $done = $true }
    if ($done) { break }
    $waited = [int]$sw.Elapsed.TotalSeconds
    if ($waited -ge $TimeoutSec) {
      $Client.CancelPendingRequests()
      Write-Progress -Id 2 -ParentId 1 -Activity $Doing -Completed
      return @{ TimedOut = $true }
    }
    Write-Progress -Id 2 -ParentId 1 -Activity $Doing -Status "$waited s (stops at $TimeoutSec s)" -PercentComplete ([int](100 * $waited / $TimeoutSec))
    if ($waited -ge $nextNote) {
      $toLog = $waited -ge $nextLog
      if ($toLog) { $nextLog = $waited + 60 }
      Write-Log "$Prefix  $Doing ($waited s)" -Color DarkGray -ConsoleOnly:(-not $toLog)
      $nextNote = $waited + 15
    }
  }
  Write-Progress -Id 2 -ParentId 1 -Activity $Doing -Completed
  if ($Task.IsCanceled) { return @{ TimedOut = $true } }
  if ($Task.IsFaulted) { return @{ Error = $Task.Exception } }
  return @{ Response = $Task.Result }
}

# Asks TallyPrime for one report. Never throws: returns ok, or why not (offline: TallyPrime isn't there at all).
function Get-TallyReply($Cfg, $Request, [string]$Prefix) {
  try { Assert-ReadOnly ([string]$Request.body) } catch { return @{ ok = $false; offline = $false; error = $_.Exception.Message } }
  $timeout = 300
  if ($Request.PSObject.Properties["timeoutSec"] -and $Request.timeoutSec) { $timeout = [Math]::Min([Math]::Max([int]$Request.timeoutSec, 30), 1800) }
  $bytes = $Utf8.GetBytes([string]$Request.body)
  $lastError = $null
  # One more try for a dropped connection; none for a timeout (it already took the full time) or a closed TallyPrime.
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $client = New-HttpClient $timeout $true
    try {
      $msg = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, $Cfg.TallyEndpoint)
      $msg.Headers.ConnectionClose = $true
      $msg.Content = New-Object System.Net.Http.ByteArrayContent(, $bytes)
      $msg.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("text/xml; charset=utf-8")
      $task = $client.SendAsync($msg)
      $got = Wait-Http $client $task $timeout $Prefix "still waiting for TallyPrime"
      if ($got.TimedOut) {
        return @{ ok = $false; offline = $false; error = "TallyPrime took longer than $timeout seconds to answer, so the request was stopped (it is asked for again later)" }
      }
      if ($got.Error) {
        $we = Find-WebException $got.Error
        if ($we -and ($we.Status -eq [System.Net.WebExceptionStatus]::ConnectFailure -or $we.Status -eq [System.Net.WebExceptionStatus]::NameResolutionFailure)) {
          return @{ ok = $false; offline = $true; error = "Unable to connect to TallyPrime at $($Cfg.TallyUrl): is it open, with the company loaded and set to act as a server?" }
        }
        $lastError = "TallyPrime's answer broke off: $(Get-ErrorText $got.Error)"
      } elseif (-not $got.Response.IsSuccessStatusCode) {
        $lastError = "TallyPrime answered with HTTP $([int]$got.Response.StatusCode)"
      } else {
        $raw = $got.Response.Content.ReadAsByteArrayAsync().Result
        return @{ ok = $true; xml = (ConvertFrom-TallyBytes $raw); size = $raw.Length; seconds = $sw.Elapsed.TotalSeconds }
      }
    } finally {
      $client.Dispose()
    }
    if ($attempt -lt 2) {
      Write-Log "$Prefix  $lastError; trying once more in 10 s" -Color Yellow
      Start-Sleep -Seconds 10
    }
  }
  return @{ ok = $false; offline = $false; error = $lastError }
}

function ConvertTo-JsonText([string]$Text) {
  if ($null -eq $Text) { return "" }
  return [System.Web.HttpUtility]::JavaScriptStringEncode($Text)
}

# One upload: the replies of one report, written straight into a gzip stream (no huge strings, nothing on disk).
function New-Upload($Results) {
  $ms = New-Object System.IO.MemoryStream
  $gz = New-Object System.IO.Compression.GZipStream($ms, [System.IO.Compression.CompressionLevel]::Optimal, $true)
  $w = New-Object System.IO.StreamWriter($gz, $Utf8, 65536)
  $w.Write('{"agent":{"version":"' + $Version + '","host":"' + (ConvertTo-JsonText $env:COMPUTERNAME) + '"},"results":[')
  $first = $true
  foreach ($r in $Results) {
    if (-not $first) { $w.Write(",") }
    $first = $false
    $w.Write('{"id":"' + (ConvertTo-JsonText $r.id) + '","ok":')
    if ($r.ok) {
      $w.Write('true,"xml":"')
      $w.Write((ConvertTo-JsonText $r.xml))
      $w.Write('"}')
    } else {
      $error1 = [string]$r.error
      if ($error1.Length -gt 1900) { $error1 = $error1.Substring(0, 1900) }
      $w.Write('false,"error":"' + (ConvertTo-JsonText $error1) + '"}')
    }
  }
  $w.Write("]}")
  $w.Dispose()
  return ,$ms.ToArray()
}

function Invoke-App($Cfg, [string]$Method, [byte[]]$Body, [int]$TimeoutSec, [string]$Prefix) {
  $client = New-HttpClient $TimeoutSec $false
  try {
    $msg = New-Object System.Net.Http.HttpRequestMessage((New-Object System.Net.Http.HttpMethod($Method)), "$($Cfg.AppUrl)/api/integrations/tally")
    $msg.Headers.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $Cfg.Token)
    $msg.Headers.Accept.ParseAdd("application/json")
    [void]$msg.Headers.UserAgent.TryParseAdd("PatMichaelsOS-TallySync/$Version")
    $msg.Headers.Add("x-tally-agent", $Version)
    $msg.Headers.Add("x-tally-host", $env:COMPUTERNAME)
    $doing = "still waiting for the app"
    if ($Body) {
      $msg.Content = New-Object System.Net.Http.ByteArrayContent(, $Body)
      $msg.Content.Headers.ContentType = New-Object System.Net.Http.Headers.MediaTypeHeaderValue("application/gzip")
      $doing = "still uploading to the app"
    }
    $task = $client.SendAsync($msg)
    $got = Wait-Http $client $task $TimeoutSec $Prefix $doing
    if ($got.TimedOut) { throw "the app didn't answer within $TimeoutSec seconds" }
    if ($got.Error) { throw (Get-ErrorText $got.Error) }
    $res = $got.Response
    $text = $Utf8.GetString($res.Content.ReadAsByteArrayAsync().Result)
    $json = $null
    try { $json = $text | ConvertFrom-Json } catch { $json = $null }
    $message = $null
    if ($json -and $json.PSObject.Properties["message"]) { $message = [string]$json.message }
    return [pscustomobject]@{ Status = [int]$res.StatusCode; Json = $json; Message = $message; Location = [string]$res.Headers.Location }
  } finally {
    $client.Dispose()
  }
}

# Calls the app, trying again after a network problem or while the app is restarting (5 s, 20 s, 60 s). Throws if it
# never gets through; returns the app's answer otherwise, refusals included.
function Invoke-AppWithRetry($Cfg, [string]$Method, [byte[]]$Body, [int]$TimeoutSec, [string]$Prefix) {
  $delays = @(5, 20, 60)
  $problem = $null
  for ($attempt = 1; $attempt -le $delays.Count + 1; $attempt++) {
    $res = $null
    try { $res = Invoke-App $Cfg $Method $Body $TimeoutSec $Prefix } catch { $problem = $_.Exception.Message }
    if ($res) {
      if ($res.Status -ge 300 -and $res.Status -lt 400) { throw "The app redirected to $($res.Location): set the app address to that (https) with -Setup" }
      if ($res.Status -lt 500) { return $res }
      $problem = "the app answered $($res.Status)"
      if ($res.Message) { $problem += ": $($res.Message)" }
    }
    if ($attempt -le $delays.Count) {
      $wait = $delays[$attempt - 1]
      Write-Log "$Prefix  couldn't reach the app ($problem); trying again in $wait s" -Color Yellow
      Start-Sleep -Seconds $wait
    }
  }
  throw "Couldn't reach the app at $($Cfg.AppUrl) after $($delays.Count + 1) tries: $problem"
}

# A refusal that every later call would get too: the run stops.
function Assert-Accepted($Reply) {
  if ($Reply.Status -eq 401) { throw "The app refused the sync token. Run -Setup again with TALLY_SYNC_TOKEN from Coolify." }
  if ($Reply.Status -eq 404) { throw "TallyPrime sync is turned off in the app (TALLY_SYNC_TOKEN isn't set in Coolify)." }
  if ($Reply.Status -eq 429) { throw "The app refused the sync for now: $($Reply.Message)" }
}

# ---- A sync run ----------------------------------------------------------------------------------------------------

function Invoke-Sync {
  $cfg = Read-Config
  # The run's time (and the 25-minute budget) counts from here, after any setup questions.
  $Clock.Restart()
  Write-Log "Sync started: version $Version on $env:COMPUTERNAME ($env:USERNAME), app $($cfg.AppUrl), TallyPrime $($cfg.TallyUrl)"
  $plan = Invoke-AppWithRetry $cfg "GET" $null 60 "Plan:"
  Assert-Accepted $plan
  if ($plan.Status -ne 200 -or -not $plan.Json) { throw "The app didn't say what to sync (HTTP $($plan.Status)): $($plan.Message)" }

  $requests = @($plan.Json.requests | Where-Object { $_ })
  if (-not $requests.Count) {
    Write-Log "Nothing is due: the app is up to date with TallyPrime." -Color Green
    return
  }
  $budget = 1500
  if ($plan.Json.PSObject.Properties["budgetSec"]) { $budget = [Math]::Min([Math]::Max([int]$plan.Json.budgetSec, 300), 3000) }
  $pause = 500
  if ($plan.Json.PSObject.Properties["pauseMs"]) { $pause = [Math]::Min([Math]::Max([int]$plan.Json.pauseMs, 0), 10000) }

  # Requests of the same report are uploaded together. An app without batches gets everything in one upload.
  $batches = New-Object System.Collections.Specialized.OrderedDictionary
  foreach ($r in $requests) {
    $name = "all"
    if ($r.PSObject.Properties["batch"] -and $r.batch) { $name = [string]$r.batch }
    if (-not $batches.Contains($name)) { $batches.Add($name, (New-Object System.Collections.ArrayList)) }
    [void]$batches[$name].Add($r)
  }
  $total = $batches.Count
  Write-Log "The app asked for $total report$(if ($total -ne 1) { 's' }) ($($requests.Count) request$(if ($requests.Count -ne 1) { 's' }) to TallyPrime). New reports start for up to $([int]($budget / 60)) minutes; the rest wait for the next run."

  $i = 0
  $n = 0
  $uploaded = 0
  $failed = 0
  $left = 0
  $notes = New-Object System.Collections.Specialized.OrderedDictionary
  foreach ($name in @($batches.Keys)) {
    $i++
    if ($Clock.Elapsed.TotalSeconds -ge $budget) {
      Write-Log "Time is up for this run; the app keeps the rest due for the next one (in 30 minutes)." -Color Yellow
      $left = $total - $i + 1
      break
    }
    $prefix = "[{0}/{1}] {2}" -f $i, $total, $name
    Write-Progress -Id 1 -Activity "TallyPrime sync" -Status "$prefix ($(Format-Elapsed $Clock.Elapsed))" -PercentComplete ([int](100 * ($i - 1) / $total))
    $results = New-Object System.Collections.ArrayList
    $offline = $false
    $received = 0
    foreach ($r in $batches[$name]) {
      $n++
      $label = [string]$r.id
      if ($r.PSObject.Properties["label"] -and $r.label) { $label = [string]$r.label }
      Write-Log "$prefix  $label - asking TallyPrime (request $n of $($requests.Count))"
      $got = Get-TallyReply $cfg $r $prefix
      if ($got.ok) {
        $received += $got.size
        Write-Log ("{0}  {1} - received {2} in {3:0.0} s" -f $prefix, $label, (Format-Size $got.size), $got.seconds)
        [void]$results.Add(@{ id = [string]$r.id; ok = $true; xml = $got.xml })
      } else {
        Write-Log "$prefix  $label - $($got.error)" -Color Red
        [void]$results.Add(@{ id = [string]$r.id; ok = $false; error = $got.error })
        if ($got.offline) { $offline = $true; break }
      }
      if ($pause) { Start-Sleep -Milliseconds $pause }
    }

    Write-Progress -Id 1 -Activity "TallyPrime sync" -Status "$prefix - compressing and uploading ($(Format-Elapsed $Clock.Elapsed))" -PercentComplete ([int](100 * ($i - 0.5) / $total))
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $body = New-Upload $results
    if ($received) {
      Write-Log ("{0}  compressed {1} from TallyPrime to {2} in {3:0.0} s; uploading" -f $prefix, (Format-Size $received), (Format-Size $body.Length), $sw.Elapsed.TotalSeconds)
    } else {
      Write-Log "$prefix  letting the app know"
    }
    $sw.Restart()
    $reply = Invoke-AppWithRetry $cfg "POST" $body 300 $prefix
    $results = $null
    $body = $null
    Assert-Accepted $reply

    $okNow = $reply.Status -ge 200 -and $reply.Status -lt 300 -and $reply.Json -and $reply.Json.ok
    $reports = @()
    if ($reply.Json -and $reply.Json.PSObject.Properties["reports"]) { $reports = @($reply.Json.reports | Where-Object { $_ }) }
    if ($reports.Count) {
      foreach ($o in $reports) {
        if ($o.ok) { Write-Log "$prefix  uploaded: $($o.message)" -Color Green }
        elseif ($o.PSObject.Properties["offline"] -and $o.offline) { Write-Log "$prefix  not read, so it stays due" -Color Yellow }
        else { Write-Log "$prefix  the app couldn't use it: $($o.message)" -Color Red }
      }
    } elseif ($okNow) {
      Write-Log "$prefix  uploaded: $($reply.Message)" -Color Green
    } else {
      Write-Log "$prefix  the app couldn't use it (HTTP $($reply.Status)): $($reply.Message)" -Color Red
    }
    # What the app noted (ledgers it couldn't class, for example), by the page that lists it: only how many, not what.
    $page = "Finance"
    if ($name -eq "payroll") { $page = "Payroll" } elseif ($name -eq "all") { $page = "Payroll and Finance" }
    $count = 0
    if ($reply.Json -and $reply.Json.PSObject.Properties["warnings"]) { $count = @($reply.Json.warnings | Where-Object { $_ }).Count }
    if ($okNow) { $notes[$page] = $count }
    Write-Log ("{0}  done ({1:0.0} s to upload)" -f $prefix, $sw.Elapsed.TotalSeconds)
    if ($okNow) { $uploaded++ } else { $failed++ }
    [GC]::Collect()

    if ($offline) {
      Write-Log "TallyPrime isn't answering, so this run stops here; the app keeps the rest due for the next run. Open TallyPrime with the company loaded (F1 > Settings > Connectivity: TallyPrime acts as Server, port 9000)." -Color Red
      $left = $total - $i
      break
    }
  }
  Write-Progress -Id 1 -Activity "TallyPrime sync" -Completed
  foreach ($page in @($notes.Keys)) {
    if ($notes[$page]) { Write-Log "The app has $($notes[$page]) note$(if ($notes[$page] -ne 1) { 's' }) on this sync: see its $page page." }
  }
  $summary = "Finished in $(Format-Elapsed $Clock.Elapsed): $uploaded of $total report$(if ($total -ne 1) { 's' }) uploaded"
  if ($failed) { $summary += ", $failed with problems" }
  if ($left) { $summary += ", $left left for the next run" }
  $color = "Green"
  if ($failed) { $color = "Yellow"; $script:ExitCode = 1 }
  Write-Log "$summary. Progress and any problems are in the app: Settings > Integrations." -Color $color
}

# ---- One run at a time on this PC ----------------------------------------------------------------------------------

$script:Lock = $null

# A scheduled run that starts while another (or -Setup's first sync) is still going leaves it be.
function Enter-SyncLock {
  $m = $null
  foreach ($scope in @("Global", "Local")) {
    try { $m = New-Object System.Threading.Mutex($false, "$scope\PatMichaelsOS-TallySync"); break } catch { $m = $null }
  }
  if (-not $m) { return $true }
  $owned = $false
  # Abandoned by a run that was stopped part-way: it is this run's now.
  try { $owned = $m.WaitOne(0) } catch { $owned = $true }
  if (-not $owned) { $m.Dispose(); return $false }
  $script:Lock = $m
  return $true
}

function Exit-SyncLock {
  if (-not $script:Lock) { return }
  try { $script:Lock.ReleaseMutex() } catch { }
  $script:Lock.Dispose()
  $script:Lock = $null
}

# ---- Setup, status, uninstall --------------------------------------------------------------------------------------

function Register-SyncTask([string]$Name) {
  $argument = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argument -WorkingDirectory $Here
  # Every 30 minutes from now on (no end date). Missed runs (PC asleep or off) start as soon as it's back.
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) -RepetitionInterval (New-TimeSpan -Minutes 30)
  # A run stops starting new reports after 25 minutes, but one may still be finishing a large month: allow 2 hours
  # before Windows stops it. A run never overlaps the next: that one is skipped.
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -Description "Copies TallyPrime's payroll and books into Pat Michaels OS every 30 minutes while this user is signed in ($PSCommandPath)." -Force | Out-Null
  Write-Log "Setup: scheduled '$Name' every 30 minutes while $env:USERNAME is signed in (first run at $((Get-Date).AddMinutes(30).ToString('HH:mm')))." -Color Green
}

function Invoke-Setup {
  Write-Host ""
  Write-Host "Pat Michaels OS - TallyPrime sync, version $Version" -ForegroundColor Cyan
  $old = $null
  if (Test-Path $ConfigPath) { $old = Get-Content -Raw -Path $ConfigPath -Encoding UTF8 | ConvertFrom-Json }
  $defaultApp = "https://os.patmichaels.com"
  $defaultTally = "http://localhost:9000"
  if ($old) { $defaultApp = $old.appUrl; $defaultTally = $old.tallyUrl }
  if ($old -and $old.PSObject.Properties["taskName"] -and $old.taskName -and -not $TaskNameGiven) { $script:TaskName = [string]$old.taskName }

  $appUrl = Read-Host "App address [$defaultApp]"
  if (-not $appUrl) { $appUrl = $defaultApp }
  $appUrl = $appUrl.Trim().TrimEnd("/")
  Assert-AppUrl $appUrl
  $tallyUrl = Read-Host "TallyPrime address [$defaultTally]"
  if (-not $tallyUrl) { $tallyUrl = $defaultTally }
  $tallyUrl = $tallyUrl.Trim().TrimEnd("/")
  Assert-TallyUrl $tallyUrl

  # The saved token is kept when Enter is pressed, if this Windows user can read it.
  $keep = $null
  if ($old -and $old.token) { try { ConvertTo-SecureString $old.token | Out-Null; $keep = $old.token } catch { $keep = $null } }
  $prompt = "Sync token (TALLY_SYNC_TOKEN from Coolify; nothing shows as you paste)"
  if ($keep) { $prompt = "Sync token (press Enter to keep the saved one)" }
  $secure = Read-Host $prompt -AsSecureString
  if ($secure.Length -eq 0 -and $keep) { $token = $keep }
  elseif ($secure.Length -lt 32) { throw "That token is too short; copy the whole TALLY_SYNC_TOKEN value" }
  else { $token = ConvertFrom-SecureString $secure }

  $config = New-Object System.Collections.Specialized.OrderedDictionary
  $config.Add("appUrl", $appUrl)
  $config.Add("tallyUrl", $tallyUrl)
  $config.Add("token", $token)
  $config.Add("taskName", $TaskName)
  [System.IO.File]::WriteAllText($ConfigPath, ($config | ConvertTo-Json), $Utf8)
  Write-Log "Setup: settings saved in $ConfigPath (the token is encrypted for $env:USERNAME on this PC only)."

  # The schedule comes first: a first sync that fails (TallyPrime closed, the network down) is simply retried by it.
  try { Register-SyncTask $TaskName }
  catch { throw "The settings are saved, but Windows wouldn't schedule the sync: $($_.Exception.Message). Run -Setup in a PowerShell window opened by the Windows user who keeps TallyPrime open." }

  try {
    $ping = [System.Net.HttpWebRequest]::Create($tallyUrl)
    $ping.Proxy = $null
    $ping.Timeout = 10000
    $ping.GetResponse().Close()
    Write-Log "Setup: TallyPrime is answering at $tallyUrl." -Color Green
  } catch {
    Write-Log "Setup: TallyPrime isn't answering at $tallyUrl. Open TallyPrime with the company loaded, and set Help (F1) > Settings > Connectivity > Client/Server configuration to Server, port 9000." -Color Yellow
  }

  if (-not (Enter-SyncLock)) {
    Write-Log "Setup is complete. A sync is already running on this PC (the scheduled task); it carries on, and its progress is in $LogPath." -Color Green
    return
  }
  Write-Host ""
  Write-Host "First sync, now. The history is copied a month at a time. TallyPrime can pause for a moment while it prepares a" -ForegroundColor Cyan
  Write-Host "large month. You can close this window whenever you like: the scheduled task carries on from where it stopped." -ForegroundColor Cyan
  Write-Host "Progress shows in the app under Settings > Integrations." -ForegroundColor Cyan
  Write-Host ""
  try { Invoke-Sync }
  catch {
    Write-Log "The first sync didn't finish: $($_.Exception.Message)" -Color Red
    Write-Log "Setup is complete all the same: the scheduled task tries again every 30 minutes." -Color Yellow
    $script:ExitCode = 1
  }
}

function Show-Status {
  Write-Host "Pat Michaels OS - TallyPrime sync, version $Version" -ForegroundColor Cyan
  $name = $TaskName
  if (Test-Path $ConfigPath) {
    $c = Get-Content -Raw -Path $ConfigPath -Encoding UTF8 | ConvertFrom-Json
    if ($c.PSObject.Properties["taskName"] -and $c.taskName) { $name = [string]$c.taskName }
    Write-Host "Settings: app $($c.appUrl), TallyPrime $($c.tallyUrl), token saved for this Windows user"
  } else {
    Write-Host "Not set up on this PC yet (run with -Setup)." -ForegroundColor Yellow
  }
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($task) {
    $info = Get-ScheduledTaskInfo -TaskName $name
    $limit = $task.Settings.ExecutionTimeLimit
    $result = switch ($info.LastTaskResult) { 0 { "fine" } 1 { "some reports had problems" } 2 { "failed" } default { "result $_" } }
    $last = "last run $($info.LastRunTime) ($result)"
    if ($info.LastTaskResult -eq 267011) { $last = "hasn't run yet" }
    if ($info.LastTaskResult -eq 267009) { $last = "running since $($info.LastRunTime)" }
    Write-Host "Scheduled task '$name': $($task.State), $last; next run $($info.NextRunTime); time limit $limit"
    if ($limit -eq "PT10M") { Write-Host "  The 10-minute limit is from an older version: run -Setup again to update it." -ForegroundColor Yellow }
  } else {
    Write-Host "No scheduled task '$name' (run with -Setup)." -ForegroundColor Yellow
  }
  if (Test-Path $LogPath) {
    Write-Host "End of $($LogPath):"
    Get-Content -Path $LogPath -Tail 25 -Encoding UTF8 | ForEach-Object { Write-Host "  $_" }
  }
}

# ---- Main ----------------------------------------------------------------------------------------------------------

# Windows PowerShell 5.1 may default to TLS 1.0, which the app refuses. "Expect: 100-continue" only adds a wait.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
[Net.ServicePointManager]::Expect100Continue = $false
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.Net.Http

if ($Status) { Show-Status; exit 0 }
Start-Log

if ($Uninstall) {
  $name = $TaskName
  if (Test-Path $ConfigPath) {
    try { $c = Get-Content -Raw -Path $ConfigPath -Encoding UTF8 | ConvertFrom-Json; if ($c.taskName) { $name = [string]$c.taskName } } catch { }
  }
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -Path $ConfigPath -ErrorAction SilentlyContinue
  Write-Log "Uninstalled: stopped syncing ('$name' removed) and forgot the token."
  exit 0
}

try {
  if ($Setup) {
    Invoke-Setup
  } elseif (Enter-SyncLock) {
    Invoke-Sync
  } else {
    Write-Log "Another sync is already running on this PC, so this one stops (the next run carries on)."
  }
} catch {
  Write-Log "Failed: $($_.Exception.Message)" -Color Red
  $script:ExitCode = 2
} finally {
  Exit-SyncLock
}
exit $script:ExitCode
