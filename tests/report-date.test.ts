import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportThroughDate} from '../backend/src/report-date';
test('weekend and Monday requests stop on the last completed weekday',()=>{
  for(const date of ['2026-10-24T14:00:00Z','2026-10-25T06:00:00Z','2026-10-26T14:00:00Z'])assert.equal(reportThroughDate(new Date(date)),'20261023');
});
test('report cutoff follows New York date across midnight and daylight saving',()=>{
  assert.equal(reportThroughDate(new Date('2026-10-27T02:00:00Z')),'20261023');
  assert.equal(reportThroughDate(new Date('2026-10-27T06:00:00Z')),'20261026');
  assert.equal(reportThroughDate(new Date('2026-11-03T04:30:00Z')),'20261030');
  assert.equal(reportThroughDate(new Date('2026-11-03T06:00:00Z')),'20261102');
});
