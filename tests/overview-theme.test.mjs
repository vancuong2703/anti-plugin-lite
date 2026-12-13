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
