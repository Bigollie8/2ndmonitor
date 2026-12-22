<#
.SYNOPSIS
  Samples what Second-Monitor Hub costs while it runs: CPU, memory, GPU time and
  video memory for its whole process tree, plus the GPU share of one other
  program (a game or a benchmark) for comparison.

.DESCRIPTION
  Read-only. Uses only Windows performance counters and process information that
  any user can read: no installs, no admin rights, no settings changed.

  Run it once per scenario with a label, for the same number of seconds each
  time, and compare the summaries. It writes <label>.csv (one row per sample)
  and <label>.json (medians and 95th percentiles) into -OutDir.

  CPU is percent of ONE core, so a tree using two full cores reads 200.
  GPU is the sum of the "3D" engine utilisation of the tree's processes, as Task
  Manager shows it. Video memory is the tree's dedicated GPU memory in MB.

.EXAMPLE
  pwsh scripts/perf-baseline/sample-hub.ps1 -Label balanced-koipond-alone -Seconds 120
  pwsh scripts/perf-baseline/sample-hub.ps1 -Label balanced-koipond-game -Seconds 120 -Beside "3DMark"
#>
param(
  [Parameter(Mandatory)] [string] $Label,
  [int] $Seconds = 120,
  [double] $IntervalSec = 1,
  [string] $Root = 'second-monitor-hub',
  [string] $Beside = '',
  [string] $OutDir = (Join-Path $PSScriptRoot 'runs')
)

$ErrorActionPreference = 'Stop'
if ($Label -notmatch '^[A-Za-z0-9._-]+$') { throw "Label may only use letters, digits, dot, dash and underscore." }

function Get-Tree([string] $rootName) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name
  $roots = @($all | Where-Object { $_.Name -ieq "$rootName.exe" })
  if (-not $roots) { return @() }
  $kids = @{}
  foreach ($p in $all) {
    if (-not $kids.ContainsKey($p.ParentProcessId)) { $kids[$p.ParentProcessId] = [System.Collections.Generic.List[object]]::new() }
    $kids[$p.ParentProcessId].Add($p)
  }
  $seen = @{}
  $queue = [System.Collections.Generic.Queue[object]]::new()
  foreach ($r in $roots) { $queue.Enqueue($r) }
  while ($queue.Count) {
    $p = $queue.Dequeue()
    if ($seen.ContainsKey([int] $p.ProcessId)) { continue }
    $seen[[int] $p.ProcessId] = $p.Name
    if ($kids.ContainsKey($p.ProcessId)) { foreach ($k in $kids[$p.ProcessId]) { $queue.Enqueue($k) } }
  }
  return $seen
}

function Get-Stat([double[]] $values) {
  if (-not $values -or $values.Count -eq 0) { return [ordered]@{ median = $null; p95 = $null; max = $null } }
  $s = @($values | Sort-Object)
  $at = { param($q) $s[[Math]::Min($s.Count - 1, [Math]::Floor($s.Count * $q))] }
  return [ordered]@{
    median = [Math]::Round((& $at 0.5), 2)
    p95    = [Math]::Round((& $at 0.95), 2)
    max    = [Math]::Round($s[-1], 2)
  }
}

$tree = Get-Tree $Root
if (-not $tree -or $tree.Count -eq 0) { throw "No running process named $Root.exe. Start the app first." }

New-Item -ItemType Directory -Force $OutDir | Out-Null
$csv = Join-Path $OutDir "$Label.csv"
$json = Join-Path $OutDir "$Label.json"

$gpuPaths = @('\GPU Engine(*engtype_3D)\Utilization Percentage', '\GPU Process Memory(*)\Dedicated Usage')
$rows = [System.Collections.Generic.List[object]]::new()
$lastCpu = @{}
$lastAt = $null
$tick = 0
$end = (Get-Date).AddSeconds($Seconds)

while ((Get-Date) -lt $end) {
  $now = Get-Date
  # The tree changes: WebView2 starts and stops helper processes. Walking it is
  # slow, so look again only every fifth sample.
  if ($tick % 5 -eq 0) { $tree = Get-Tree $Root }
  $tick++
  if ($tree.Count -eq 0) { Write-Warning "$Root.exe has exited; stopping early."; break }

  $cpuMs = 0.0; $ws = 0.0
  $procs = Get-Process -Id @($tree.Keys) -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    $t = $p.TotalProcessorTime.TotalMilliseconds
    if ($lastCpu.ContainsKey($p.Id)) { $cpuMs += [Math]::Max(0, $t - $lastCpu[$p.Id]) }
    $lastCpu[$p.Id] = $t
    $ws += $p.WorkingSet64
  }

  $hubGpu = 0.0; $allGpu = 0.0; $besideGpu = 0.0; $vram = 0.0
  $besidePids = @{}
  if ($Beside) { Get-Process -Name $Beside -ErrorAction SilentlyContinue | ForEach-Object { $besidePids[$_.Id] = $true } }
  try {
    $samples = (Get-Counter -Counter $gpuPaths -ErrorAction Stop).CounterSamples
    foreach ($s in $samples) {
      if ($s.InstanceName -notmatch 'pid_(\d+)') { continue }
      $id = [int] $Matches[1]
      if ($s.Path -like '*gpu engine*') {
        $allGpu += $s.CookedValue
        if ($tree.ContainsKey($id)) { $hubGpu += $s.CookedValue }
        if ($besidePids.ContainsKey($id)) { $besideGpu += $s.CookedValue }
      } elseif ($tree.ContainsKey($id)) {
        $vram += $s.CookedValue
      }
    }
  } catch {
    Write-Warning "GPU counters were not readable for one sample: $($_.Exception.Message)"
  }

  if ($lastAt) {
    $wall = ($now - $lastAt).TotalMilliseconds
    $rows.Add([pscustomobject]@{
      t            = [Math]::Round(($now - $end.AddSeconds(-$Seconds)).TotalSeconds, 1)
      processes    = $tree.Count
      cpuPctOfCore = [Math]::Round(100 * $cpuMs / $wall, 1)
      workingSetMb = [Math]::Round($ws / 1MB, 1)
      hubGpuPct    = [Math]::Round($hubGpu, 1)
      besideGpuPct = [Math]::Round($besideGpu, 1)
      allGpuPct    = [Math]::Round($allGpu, 1)
      hubVramMb    = [Math]::Round($vram / 1MB, 1)
    })
  }
  $lastAt = $now
  $spent = ((Get-Date) - $now).TotalSeconds
  if ($spent -lt $IntervalSec) { Start-Sleep -Milliseconds ([int] (1000 * ($IntervalSec - $spent))) }
}

if ($rows.Count -eq 0) { throw "No samples were taken. Use a longer -Seconds." }
$rows | Export-Csv -NoTypeInformation -Path $csv

$summary = [ordered]@{
  label        = $Label
  takenAt      = (Get-Date).ToString('s')
  seconds      = $Seconds
  samples      = $rows.Count
  root         = $Root
  beside       = $Beside
  cpuPctOfCore = Get-Stat ([double[]] $rows.cpuPctOfCore)
  workingSetMb = Get-Stat ([double[]] $rows.workingSetMb)
  hubGpuPct    = Get-Stat ([double[]] $rows.hubGpuPct)
  besideGpuPct = Get-Stat ([double[]] $rows.besideGpuPct)
  allGpuPct    = Get-Stat ([double[]] $rows.allGpuPct)
  hubVramMb    = Get-Stat ([double[]] $rows.hubVramMb)
  vramGrowthMb = [Math]::Round(($rows[-1].hubVramMb - $rows[0].hubVramMb), 1)
  wsGrowthMb   = [Math]::Round(($rows[-1].workingSetMb - $rows[0].workingSetMb), 1)
}
$summary | ConvertTo-Json -Depth 4 | Set-Content -Path $json
$summary | ConvertTo-Json -Depth 4
