import assert from 'node:assert/strict';
import test from 'node:test';
import {reportPollDelay, waitForReportPoll} from '../frontend/src/modules/reports/polling';

test('status checks follow the server delay, with bounded fallback for older responses', () => {
  assert.equal(reportPollDelay({status:'waiting',pollAfterMs:6374}),6374);
  assert.equal(reportPollDelay({status:'queued',pollAfterMs:350}),350);
  assert.equal(reportPollDelay({status:'waiting',pollAfterMs:-1}),250);
  assert.equal(reportPollDelay({status:'waiting',pollAfterMs:100000}),60000);
  assert.equal(reportPollDelay({status:'waiting'}),5000);
});
test('an overdue check waits for visibility and a cancelled hidden check stays cancelled', async () => {
  const tab = Object.assign(new EventTarget(), {hidden:true});
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {configurable:true, value:tab});
  try {
    const controller = new AbortController();
    let visibleChecks = 0;
    const waiting = waitForReportPoll(0, controller.signal).then(()=>visibleChecks++);
    await new Promise(resolve=>setTimeout(resolve, 5));
    assert.equal(visibleChecks,0);
    tab.hidden=false;tab.dispatchEvent(new Event('visibilitychange'));await waiting;
    assert.equal(visibleChecks,1);
    tab.hidden=true;
    const cancelled=waitForReportPoll(0,controller.signal);
    controller.abort();await assert.rejects(cancelled,{name:'AbortError'});
    tab.hidden=false;tab.dispatchEvent(new Event('visibilitychange'));
  } finally {
    if(prior) Object.defineProperty(globalThis,'document',prior);
    else Reflect.deleteProperty(globalThis,'document');
  }
});
