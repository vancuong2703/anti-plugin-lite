import { execFile } from 'node:child_process';

export const DEBUG_FLAG = '--remote-debugging-port=0';

export function planShortcuts(infos) {
  const toPatch = [];
  const preexisting = [];
  for (const i of infos) {
    if (!i.isAntigravity) continue;
    (i.hasDebugFlag ? preexisting : toPatch).push(i.path);
  }
  return { toPatch, preexisting };
}

function runPs(script, env) {
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

const LIST_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$dirs = @(
  @{ P = [Environment]::GetFolderPath('Desktop'); D = 0 },
  @{ P = (Join-Path $env:USERPROFILE 'OneDrive\\Desktop'); D = 0 },
  @{ P = (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'); D = 2 },
  @{ P = (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'); D = 0 }
)
$sh = New-Object -ComObject WScript.Shell
$out = @()
foreach ($d in $dirs) {
  if (-not $d.P -or -not (Test-Path $d.P)) { continue }
  Get-ChildItem -LiteralPath $d.P -Filter *.lnk -File -Recurse -Depth $d.D | ForEach-Object {
    $l = $sh.CreateShortcut($_.FullName)
    $out += [pscustomobject]@{
      path = $_.FullName
      isAntigravity = ($l.TargetPath -like '*\\Antigravity.exe')
      hasDebugFlag = ([string]$l.Arguments).Contains('--remote-debugging-port')
    }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

export async function listShortcutInfos() {
  const out = (await runPs(LIST_SCRIPT, {})).trim();
  if (!out) return [];
  const v = JSON.parse(out);
  return Array.isArray(v) ? v : [v];
}

const SET_SCRIPT = `
$ErrorActionPreference = 'Stop'
$paths = $env:AGY_LITE_PATHS | ConvertFrom-Json
$on = $env:AGY_LITE_FLAG_ON -eq '1'
$flag = $env:AGY_LITE_FLAG
$sh = New-Object -ComObject WScript.Shell
foreach ($p in @($paths)) {
  $l = $sh.CreateShortcut($p)
  $args0 = [string]$l.Arguments
  if ($on) {
    if (-not $args0.Contains('--remote-debugging-port')) { $l.Arguments = ($args0 + ' ' + $flag).Trim(); $l.Save() }
  } else {
    $new = ($args0 -replace ('(^|\\s)' + [regex]::Escape($flag) + '(?=\\s|$)'), '').Trim()
    if ($new -ne $args0.Trim()) { $l.Arguments = $new; $l.Save() }
  }
}
`;

export async function setDebugFlag(paths, on) {
  if (!paths.length) return;
  await runPs(SET_SCRIPT, {
    AGY_LITE_PATHS: JSON.stringify(paths),
    AGY_LITE_FLAG_ON: on ? '1' : '0',
    AGY_LITE_FLAG: DEBUG_FLAG,
  });
}
