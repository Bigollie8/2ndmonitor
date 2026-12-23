#!/usr/bin/env bash
# One cheap check at a time, across every agent and the lead, 10 seconds at most.
# For use while the owner is at the PC: every test or probe an agent runs goes
# through this, so checks never overlap and none can run on.
# Usage: bash runlock.sh <command> [args...]   (runs in the caller's directory)
# Waits for the lock, runs the command, and releases the lock when it has ended.
# If it is still running after 10 seconds, the whole process tree it started is
# stopped first, the lock is released, and the exit code is 124: treat that
# result as INCONCLUSIVE, never as a pass or a fail. Split the check or defer it.
LIMIT=10
LOCK="${RUNLOCK_DIR:-${TMPDIR:-/tmp}/2ndmonitor-runlock}"   # one lock for every agent on this machine
[ $# -gt 0 ] || { echo "usage: runlock.sh <command...>" >&2; exit 2; }
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  if [ -d "$LOCK" ]; then
    age=$(( $(date +%s) - $(stat -c %Y "$LOCK" 2>/dev/null || date +%s) ))
    if [ "$age" -gt 60 ]; then rmdir "$LOCK" 2>/dev/null; continue; fi   # its holder died
  fi
  sleep 1; waited=$((waited + 1))
  if [ "$waited" -gt 300 ]; then echo "runlock: gave up after waiting 5 minutes for another check" >&2; exit 3; fi
done
trap 'rmdir "$LOCK" 2>/dev/null' EXIT
echo "runlock: running (waited ${waited}s, limit ${LIMIT}s)" >&2
"$@" &
pid=$!
ticks=0
while kill -0 "$pid" 2>/dev/null; do
  if [ "$ticks" -ge $((LIMIT * 5)) ]; then
    winpid=$(cat "/proc/$pid/winpid" 2>/dev/null)
    left=$(powershell.exe -NoProfile -NonInteractive -Command "
      \$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
      \$kids = @{}
      foreach (\$p in \$all) { if (-not \$kids.ContainsKey([int]\$p.ParentProcessId)) { \$kids[[int]\$p.ParentProcessId] = @() }; \$kids[[int]\$p.ParentProcessId] += [int]\$p.ProcessId }
      \$tree = New-Object System.Collections.Generic.List[int]
      \$queue = New-Object System.Collections.Generic.Queue[int]
      \$queue.Enqueue($winpid)
      while (\$queue.Count) { \$id = \$queue.Dequeue(); if (\$tree.Contains(\$id)) { continue }; \$tree.Add(\$id); if (\$kids.ContainsKey(\$id)) { foreach (\$k in \$kids[\$id]) { \$queue.Enqueue(\$k) } } }
      for (\$i = \$tree.Count - 1; \$i -ge 0; \$i--) { try { Stop-Process -Id \$tree[\$i] -Force -ErrorAction Stop } catch {} }
      Start-Sleep -Milliseconds 300
      (\$tree | Where-Object { Get-Process -Id \$_ -ErrorAction SilentlyContinue } | Measure-Object).Count
    " 2>/dev/null | tr -d '\r\n ')
    kill -9 "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
    echo "runlock: TIMEOUT after ${LIMIT}s. Result is INCONCLUSIVE. Processes of this run still alive: ${left:-unknown}" >&2
    exit 124
  fi
  sleep 0.2; ticks=$((ticks + 1))
done
wait "$pid"
