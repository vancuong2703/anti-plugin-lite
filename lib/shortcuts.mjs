import { execFile } from 'node:child_process';
import { powershellPath } from './winbin.mjs';
import fs from 'node:fs';
import path from 'node:path';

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

export function runPs(script, env = {}) {
  return new Promise((resolve, reject) => {
    execFile(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

export const LIST_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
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

export async function listShortcutInfos(runner = runPs) {
  const out = String(await runner(LIST_SCRIPT, {})).replace(/^﻿/, '').trim();
  if (!out) return [];
  const v = JSON.parse(out);
  return Array.isArray(v) ? v : [v];
}

export const SET_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$paths = $env:AGY_LITE_PATHS | ConvertFrom-Json
$on = $env:AGY_LITE_FLAG_ON -eq '1'
$flag = $env:AGY_LITE_FLAG
$sh = New-Object -ComObject WScript.Shell
foreach ($p in @($paths)) {
  if (-not (Test-Path -LiteralPath $p)) { Write-Output ('SKIPPED:' + $p); continue }
  $l = $sh.CreateShortcut($p)
  if (-not ($l.TargetPath -like '*\\Antigravity.exe')) { Write-Output ('SKIPPED:' + $p); continue }
  $args0 = [string]$l.Arguments
  if ($on) {
    if (-not $args0.Contains('--remote-debugging-port')) { $l.Arguments = ($args0 + ' ' + $flag).Trim(); $l.Save() }
  } else {
    $new = ($args0 -replace ('(^|\\s)' + [regex]::Escape($flag) + '(?=\\s|$)'), '').Trim()
    if ($new -ne $args0.Trim()) { $l.Arguments = $new; $l.Save() }
  }
}
`;

/** Returns the list of paths that were skipped (missing or not an Antigravity shortcut). */
export async function setDebugFlag(paths, on, runner = runPs) {
  if (!paths.length) return [];
  const out = await runner(SET_SCRIPT, {
    AGY_LITE_PATHS: JSON.stringify(paths),
    AGY_LITE_FLAG_ON: on ? '1' : '0',
    AGY_LITE_FLAG: DEBUG_FLAG,
  });
  return String(out ?? '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.startsWith('SKIPPED:')).map((l) => l.slice(8));
}

const stateFile = (dataDir) => path.join(dataDir, 'launcher-state.json');

function readState(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8'));
    return { added: Array.isArray(s.added) ? s.added : [], preexisting: Array.isArray(s.preexisting) ? s.preexisting : [] };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function writeState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = stateFile(dataDir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, stateFile(dataDir));
}

const ci = (p) => p.toLowerCase();

/** Patch Antigravity shortcuts; state is persisted BEFORE patching so a failure never orphans a flag. */
export async function installShortcuts(dataDir, runner = runPs) {
  const infos = await listShortcutInfos(runner);
  const prev = readState(dataDir)?.added ?? [];
  const prevSet = new Set(prev.map(ci));
  const { toPatch, preexisting } = planShortcuts(infos);
  const keptAdded = preexisting.filter((p) => prevSet.has(ci(p)));
  const realPre = preexisting.filter((p) => !prevSet.has(ci(p)));
  const added = [...toPatch, ...keptAdded];
  writeState(dataDir, { added, preexisting: realPre });
  const skipped = await setDebugFlag(toPatch, true, runner);
  return { added, preexisting: realPre, skipped };
}

/** Remove the flag only from shortcuts we added. Returns {failed, skipped}. */
export async function revertShortcuts(dataDir, runner = runPs) {
  const state = readState(dataDir);
  if (!state || !state.added.length) return { failed: [], skipped: [] };
  try {
    return { failed: [], skipped: await setDebugFlag(state.added, false, runner) };
  } catch {
    return { failed: state.added, skipped: [] };
  }
}
