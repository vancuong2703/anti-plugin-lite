param([string]$Label)
$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Antigravity.exe' })
$procs += @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'agy-lite' })
$rows = foreach ($p in $procs) {
  $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if (-not $gp) { continue }
  $cmd = $p.CommandLine
  $kind = if ($p.Name -eq 'node.exe') { 'node:agy-lite' } elseif ($cmd -match '--type=(\S+)') { $Matches[1] } elseif ($cmd -match '(main\.mjs|launch\.mjs \S+)') { 'node:' + $Matches[1] } else { 'browser' }
  [pscustomobject]@{ Kind=$kind; WS=$gp.WorkingSet64/1MB; Priv=$gp.PrivateMemorySize64/1MB }
}
$sum = { param($r) [pscustomobject]@{ N=@($r).Count; WS_MB=[math]::Round((@($r) | Measure-Object WS -Sum).Sum,0); Priv_MB=[math]::Round((@($r) | Measure-Object Priv -Sum).Sum,0) } }
"== $Label =="
$rows | Group-Object Kind | ForEach-Object { $s = & $sum $_.Group; [pscustomobject]@{ Kind=$_.Name; N=$s.N; WS_MB=$s.WS_MB; Priv_MB=$s.Priv_MB } } | Sort-Object WS_MB -Descending | Format-Table -AutoSize | Out-String
$t = & $sum $rows
"TOTAL: $($t.N) procs, WS=$($t.WS_MB) MB, Private=$($t.Priv_MB) MB"
