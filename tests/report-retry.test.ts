import test from 'node:test';
import assert from 'node:assert/strict';
import {createReportSubmissions, freezeReportRequest, retryReportRequest, reportRetryLabel, type ReportFailure} from '../frontend/src/modules/reports/request-context';
import type {PublicReportJob} from '../backend/src/reports-store';

test('restored October failure retries October with a new key while the November draft is unchanged', () => {
  const draft = {from: '20261101', to: '20261130'}, before = structuredClone(draft);
  const job = {id: 'restored', from: '20261001', to: '20261031', status: 'failed'} as PublicReportJob;
  const failure: ReportFailure = {kind: 'task', job, message: 'Synthetic failure'};
  const retry = retryReportRequest(failure)!;
  assert.deepEqual(retry.range, {from: '20261001', to: '20261031'}); assert.equal(retry.refresh, true);
  assert.notEqual(retry.key, retryReportRequest(failure)!.key); assert.deepEqual(draft, before);
  assert.match(reportRetryLabel(failure), /20261001.*20261031/);
});
test('bottom refresh and alert retries share an unresolved POST even across draft and operation changes', () => {
  const requests = createReportSubmissions(), october = {from:'20261001',to:'20261031'};
  const first = requests.start(october, true);
  const failure: ReportFailure = {kind:'request', request:first, message:'timeout'};
  const resend = retryReportRequest(failure)!;
  assert.equal(requests.start(resend.range, resend.refresh, resend), first);
  assert.notEqual(requests.start(october, false).key, first.key);
  assert.notEqual(requests.start({from:'20261101',to:'20261130'}, true).key, first.key);
  assert.equal(requests.start({...october}, true), first);
  requests.acknowledge(first);
  const second = requests.start(october, true);
  assert.notEqual(second.key, first.key);
  requests.acknowledge(first);
  assert.equal(requests.start(october, true), second);
});
test('unknown POST outcome reuses the exact frozen body and key; reading or polling cannot create a new request', () => {
  const draft = {from: '20261001', to: '20261031'}, request = freezeReportRequest(draft, false, 'original-key');
  draft.from = '20261101';
  assert.equal(retryReportRequest({kind: 'request', request, message: 'timeout'}), request);
  assert.equal(request.range.from, '20261001'); assert.equal(request.key, 'original-key');
  for (const failure of [{kind: 'read', id: 'history'}, {kind: 'list'}, {kind: 'download', hash: 'synthetic'}, {kind: 'task', job: {status: 'waiting'}}]) assert.equal(retryReportRequest({...failure, message: 'timeout'} as ReportFailure), null);
});
