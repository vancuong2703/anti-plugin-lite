import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOverviewTheme, findOverviewLayout, mountOverviewSection } from '../renderer/core/overview-theme.js';

test('Overview locates native subagent and Background Tasks peers, not a nested nav row', () => {
  const heading = { textContent:'Subagents 2', querySelector:()=>null };
  const row = { textContent:'Native worker', querySelector:()=>null };
  const native = { querySelector:()=>heading, querySelectorAll:()=>[heading,row] };
  const bg = { querySelector:()=>({textContent:'Background Tasks 3'}) };
  const host = { children:[native,bg], querySelector:()=>null };
  const legacy = { parentNode:{} };
  const doc = { querySelector:sel=>sel.includes('host')?host:legacy };
  const layout = findOverviewLayout(doc);
  assert.deepEqual(layout, {host,before:bg,header:heading,row});
  const calls = [];
  host.insertBefore = (node,before)=>calls.push([node,before]);
  const custom = {};
  mountOverviewSection(custom,layout);
  assert.deepEqual(calls, [[custom,bg]]);
});
test('Overview uses native computed font, size and weight with undefined-safe fallback', () => {
  const values = new Map();
  const style = { setProperty:(k,v)=>values.set(k,v), getPropertyValue:k=>values.get(k) };
  const row = {querySelector:()=>null};
  const heading = {querySelector:()=>null};
  applyOverviewTheme({style}, {row,header:heading}, node => node===row
    ? {fontFamily:'Native',fontSize:'14px',fontWeight:'400',lineHeight:'20px'}
    : {fontFamily:'Native',fontSize:'13px',fontWeight:'500',lineHeight:'18px'});
  assert.equal(values.get('--agy-ov-row-weight'), '400');
  assert.equal(values.get('--agy-ov-header-weight'), '500');
  assert.equal(values.get('--agy-ov-row-size'), '14px');
  assert.equal(values.get('--agy-ov-header-font'), 'Native');
  assert.doesNotThrow(()=>applyOverviewTheme({style},{},()=>{throw Error('no sample');}));
});

test('Overview discovers nested overview-panel divide-y sections and samples header opacity and padding', () => {
  const subLabel = { textContent:'Subagents' };
  const subBtn = { textContent:'Subagents 2', querySelector:sel=>sel==='span'?subLabel:null };
  const subSec = { querySelector:()=>subBtn, querySelectorAll:()=>[subBtn] };
  const bgBtn = { textContent:'Background Tasks 25', querySelector:()=>null };
  const bgSec = { querySelector:()=>bgBtn, querySelectorAll:()=>[bgBtn] };
  const navSec = { className:'flex flex-col gap-px px-1 pb-1', querySelector:()=>null };
  const terminalRow = { parentNode:navSec, textContent:'Terminal', querySelector:()=>null };
  const sections = { className:'flex flex-col divide-y divide-border', children:[navSec, subSec, bgSec], querySelector:()=>null };
  navSec.parentNode = sections;
  const panel = { children:[sections], querySelector:()=>null };
  const gutter = { children:[panel], querySelector:()=>null };
  const host = { children:[gutter], querySelector:sel=>sel.includes('overview-panel')&&!sel.includes('host')?panel:null };
  const doc = {
    querySelector: sel => sel === '[data-testid="overview-panel-host"]' ? host
      : sel === '[data-testid="overview-panel"]' ? panel : terminalRow,
  };
  const layout = findOverviewLayout(doc);
  assert.equal(layout.host, sections);
  assert.equal(layout.before, bgSec);
  assert.equal(layout.header, subBtn);

  const values = new Map();
  const style = { setProperty:(k,v)=>values.set(k,v), getPropertyValue:k=>values.get(k) };
  applyOverviewTheme({ style }, layout, node => {
    if (node === subLabel) return { fontFamily:'Segoe UI', fontSize:'13.7143px', fontWeight:'500', lineHeight:'18.2857px', color:'rgb(0, 0, 0)', opacity:'0.5' };
    if (node === subBtn) return { padding:'4px 6px 4px 8px' };
    return { fontFamily:'Segoe UI', fontSize:'14px', fontWeight:'400', lineHeight:'20px', color:'rgb(39, 39, 42)' };
  });
  assert.equal(values.get('--agy-ov-header-size'), '13.7143px');
  assert.equal(values.get('--agy-ov-header-opacity'), '0.5');
  assert.equal(values.get('--agy-ov-header-pad'), '4px 6px 4px 8px');
});

test('Overview returns null host when overview-panel-host is main chat viewport and panel is closed', () => {
  const convView = { getAttribute: attr => attr === 'data-testid' ? 'conversation-view' : null };
  const host = {
    children: [convView],
    querySelector: sel => sel.includes('conversation-view') ? convView : null,
  };
  const doc = {
    querySelector: sel => sel === '[data-testid="overview-panel-host"]' ? host : null,
  };
  const layout = findOverviewLayout(doc);
  assert.deepEqual(layout, { host: null, before: null, header: null, row: null });
});
