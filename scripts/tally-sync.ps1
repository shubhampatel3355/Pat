<#
.SYNOPSIS
  Copies TallyPrime's payroll and books into Pat Michaels OS. Runs on the Windows PC where TallyPrime is open.

.DESCRIPTION
  Asks the app which reports it needs, asks TallyPrime for them (http://localhost:9000 by default) and posts
  Tally's replies to the app over HTTPS (gzipped). It only ever reads from Tally: it refuses any request that isn't an
  export.
  Nothing is installed and no port is opened; the PC only makes outgoing connections.

  First time (asks for the app address and the sync token, then syncs every 30 minutes on its own):
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Setup
  Sync now:
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1
  Stop syncing and forget the token:
      powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Uninstall

  The token is saved encrypted for this Windows user only (Windows DPAPI). Activity is logged to tally-sync.log
  next to this file.
#>
[CmdletBinding()]
param([switch]$Setup, [switch]$Uninstall)

$ErrorActionPreference = "Stop"
$Version = "1.1"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $Here "tally-sync.config.json"
$LogPath = Join-Path $Here "tally-sync.log"
$TaskName = "Pat Michaels OS - TallyPrime sync"

# Windows PowerShell 5.1 may default to TLS 1.0, which the app refuses.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Write-Log([string]$Message) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Write-Host $line
  Add-Content -Path $LogPath -Value $line -Encoding UTF8
  $lines = @(Get-Content -Path $LogPath -Encoding UTF8)
  if ($lines.Count -gt 1000) { $lines | Select-Object -Last 500 | Set-Content -Path $LogPath -Encoding UTF8 }
}

function Read-Config {
  if (-not (Test-Path $ConfigPath)) {
    throw "Not set up yet. Run: powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Setup"
  }
  $c = Get-Content -Raw -Path $ConfigPath -Encoding UTF8 | ConvertFrom-Json
  $secure = ConvertTo-SecureString $c.token
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  [pscustomobject]@{ AppUrl = $c.appUrl.TrimEnd("/"); TallyUrl = $c.tallyUrl.TrimEnd("/"); Token = $token }
}

# Tally answers in UTF-8 or UTF-16 depending on version and settings.
function ConvertFrom-TallyBytes([byte[]]$Raw) {
  if ($Raw.Length -ge 2 -and $Raw[0] -eq 0xFF -and $Raw[1] -eq 0xFE) { return [Text.Encoding]::Unicode.GetString($Raw, 2, $Raw.Length - 2) }
  if ($Raw.Length -ge 3 -and $Raw[0] -eq 0xEF -and $Raw[1] -eq 0xBB -and $Raw[2] -eq 0xBF) { return [Text.Encoding]::UTF8.GetString($Raw, 3, $Raw.Length - 3) }
  if ($Raw.Length -ge 2 -and $Raw[1] -eq 0) { return [Text.Encoding]::Unicode.GetString($Raw) }
  return [Text.Encoding]::UTF8.GetString($Raw)
}

function Invoke-Tally([string]$TallyUrl, [string]$Body) {
  # Read-only: refuse anything but an export, whatever the app asks for.
  if ($Body -notmatch "<TALLYREQUEST>\s*Export" -or $Body -match "<TALLYREQUEST>\s*(Import|Execute)" -or $Body -match "<IMPORTDATA>" -or $Body -match 'ACTION="(Create|Alter|Delete|Cancel)"') {
    throw "Refused a request that isn't a plain export (this program only reads from TallyPrime)"
  }
  $res = Invoke-WebRequest -Uri $TallyUrl -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($Body)) -ContentType "text/xml; charset=utf-8" -UseBasicParsing -TimeoutSec 180
  return ConvertFrom-TallyBytes $res.RawContentStream.ToArray()
}

# A year of Day Book XML is large; it shrinks about tenfold.
function ConvertTo-Gzip([byte[]]$Bytes) {
  $out = New-Object IO.MemoryStream
  $gz = New-Object IO.Compression.GZipStream($out, [IO.Compression.CompressionMode]::Compress)
  $gz.Write($Bytes, 0, $Bytes.Length)
  $gz.Close()
  return ,$out.ToArray()
}

# The app explains a refusal in its reply ({ "message": ... }); Windows PowerShell keeps that body on the exception.
function Get-ErrorText($ErrorRecord) {
  $text = $null
  if ($ErrorRecord.ErrorDetails -and $ErrorRecord.ErrorDetails.Message) {
    $text = $ErrorRecord.ErrorDetails.Message
  } elseif ($ErrorRecord.Exception.Response) {
    try {
      $stream = $ErrorRecord.Exception.Response.GetResponseStream()
      if ($stream.CanSeek) { $stream.Position = 0 }
      $text = (New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd()
    } catch { $text = $null }
  }
  if ($text) {
    try { $message = ($text | ConvertFrom-Json).message } catch { $message = $null }
    if ($message) { return $message }
    return $text
  }
  return $ErrorRecord.Exception.Message
}

function Invoke-Sync {
  $cfg = Read-Config
  $headers = @{ Authorization = "Bearer $($cfg.Token)" }
  $endpoint = "$($cfg.AppUrl)/api/integrations/tally"
  try { $plan = Invoke-RestMethod -Uri $endpoint -Method Get -Headers $headers -TimeoutSec 60 }
  catch { throw "Couldn't sync with the app at $($cfg.AppUrl): $(Get-ErrorText $_)" }

  $results = @()
  foreach ($r in @($plan.requests)) {
    try {
      $xml = Invoke-Tally $cfg.TallyUrl $r.body
      $results += @{ id = $r.id; ok = $true; xml = $xml }
    } catch {
      $results += @{ id = $r.id; ok = $false; error = $_.Exception.Message }
    }
  }

  $json = @{ agent = @{ version = $Version; host = $env:COMPUTERNAME }; results = $results } | ConvertTo-Json -Depth 6 -Compress
  $body = ConvertTo-Gzip ([Text.Encoding]::UTF8.GetBytes($json))
  try {
    $reply = Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -Body $body -ContentType "application/gzip" -TimeoutSec 600
    Write-Log $reply.message
    foreach ($w in @($reply.warnings)) { if ($w) { Write-Log "  note: $w" } }
  } catch {
    throw "The app didn't accept the sync: $(Get-ErrorText $_)"
  }
}

function Invoke-Setup {
  $appUrl = Read-Host "App address [https://os.patmichaels.com]"
  if (-not $appUrl) { $appUrl = "https://os.patmichaels.com" }
  $tallyUrl = Read-Host "TallyPrime address [http://localhost:9000]"
  if (-not $tallyUrl) { $tallyUrl = "http://localhost:9000" }
  $secure = Read-Host "Sync token (TALLY_SYNC_TOKEN from Coolify; nothing shows as you paste)" -AsSecureString
  if ($secure.Length -lt 32) { throw "That token is too short; copy the whole TALLY_SYNC_TOKEN value" }
  @{ appUrl = $appUrl; tallyUrl = $tallyUrl; token = (ConvertFrom-SecureString $secure) } | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
  Write-Host "Saved (the token is encrypted for this Windows user only)."

  try {
    Invoke-WebRequest -Uri $tallyUrl -UseBasicParsing -TimeoutSec 10 | Out-Null
    Write-Host "TallyPrime is answering at $tallyUrl."
  } catch {
    Write-Warning "TallyPrime isn't answering at $tallyUrl. Open TallyPrime with the company loaded, and set Help (F1) > Settings > Connectivity > Client/Server configuration to Server, port 9000."
  }

  Invoke-Sync

  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 30)
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "Copies TallyPrime's payroll and books into Pat Michaels OS every 30 minutes while this user is signed in." -Force | Out-Null
  Write-Host "Scheduled: syncs every 30 minutes while you're signed in to Windows ('$TaskName' in Task Scheduler)."
}

try {
  if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Path $ConfigPath -ErrorAction SilentlyContinue
    Write-Host "Stopped syncing and removed the saved token."
  } elseif ($Setup) {
    Invoke-Setup
  } else {
    Invoke-Sync
  }
} catch {
  Write-Log "Failed: $($_.Exception.Message)"
  exit 1
}
