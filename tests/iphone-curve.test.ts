import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calendarAxis, chartRows, nearestClose, valueTicks} from '../frontend/src/modules/iphone/series';
import {performance} from '../ios/Preview/ledger';

const preview=performance('all','twr');
const history=chartRows(preview,preview.snapshotId,'all');
const first=history[0], last=history.at(-1)!;
const day=86400000;

test('the November readout uses the same recorded date and NAV as the selected marker',()=>{
  const at=Date.UTC(2026,10,18);
  assert.deepEqual(history[nearestClose(history,at)],{at,date:'20261118',nav:'126589.65',value:126589.65});
  assert.equal(history.at(-18)?.at,at);
  assert.equal(history[nearestClose(history,last.at+day)],last);
  assert.equal(history[nearestClose(history,first.at-day)],first);
});

test('a selection in a gap snaps to the nearest close on the actual timeline',()=>{
  const friday=Date.UTC(2026,10,20);
  for (const [offset,date] of [[0,'20261120'],[1,'20261120'],[1.5,'20261120'],[2,'20261123'],[3,'20261123']] as const)
    assert.equal(history[nearestClose(history,friday+offset*day)].date,date);
});

test('the full preview shows UTC month starts and a uniform scale enclosing all values',()=>{
  const axis=calendarAxis(first.at,last.at);
  assert.deepEqual(axis.ticks.map(axis.format),['7月','8月','9月','10月','11月','12月']);
  assert.equal(axis.ticks[4],Date.UTC(2026,10,1));
  assert.deepEqual(valueTicks(history),[108000,112000,116000,120000,124000,128000,132000]);
});

test('day, year-crossing and multi-year calendar ticks stay distinct and inside the data domain',()=>{
  const start=Date.UTC(2024,1,28);
  for (const length of [1,2,31,60,61,173,365,500,1000,2100,7200]) {
    const end=start+length*day;
    const axis=calendarAxis(start,end);
    assert.ok(axis.ticks.length>0 && axis.ticks.length<=7);
    assert.equal(new Set(axis.ticks.map(axis.format)).size,axis.ticks.length);
    assert.ok(axis.ticks.every(at=>at>=start && at<=end));
  }
  const leapDay=calendarAxis(start,start+2*day);
  assert.deepEqual(leapDay.ticks.map(leapDay.format),['2/28','2/29','3/1']);
});

test('one close and constant or negative NAV series still have usable labels and bounds',()=>{
  const axis=calendarAxis(first.at,first.at);
  assert.deepEqual(axis.ticks,[first.at]);
  assert.equal(nearestClose([first],first.at+day),0);
  for (const values of [[0],[1,1],[12.34,12.35],[-102,-100],[-0.5,0.25],[-0.01,-0.01]]) {
    const ticks=valueTicks(values.map(value=>({...first,value})));
    assert.ok(ticks[0]<=Math.min(...values) && ticks.at(-1)!>=Math.max(...values));
    assert.ok(ticks.length>=2 && ticks.length<=8);
    assert.ok(ticks.every((v,i)=>Number.isFinite(v) && (!i || v>ticks[i-1])));
  }
});

test('nondecimal and incomplete data cannot turn into amounts or date labels',()=>{
  for (const nav of ['0x20','0b101','Infinity',' ']) {
    assert.throws(()=>chartRows({...preview,navPoints:[{date:'20261118',nav}]},preview.snapshotId,'all'));
  }
  assert.throws(()=>chartRows({...preview,navPoints:[{date:20261118 as unknown as string,nav:'1'}]},preview.snapshotId,'all'));
});
