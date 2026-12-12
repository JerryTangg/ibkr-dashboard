import test from 'node:test';
import assert from 'node:assert/strict';
import type {Row} from '../backend/src/accounting';
import {evaluateContract, identifyIssuer, localInstant, releaseWindow} from '../backend/src/option-earnings/domain';
import {officialUrl, parseNotice} from '../backend/src/option-earnings/sources';
import type {EarningsSchedule, Release} from '../backend/src/option-earnings/types';
import {syntheticAnnouncement, syntheticNoticeUrl} from './fixtures/option-earnings';

const source = {title: 'Synthetic release', url: syntheticNoticeUrl, published: '2026-12-10', evidence: 'Synthetic', hash: 'a'.repeat(64)};
const event: Release = {date: '2027-01-13', time: null, timeZone: 'America/New_York', session: 'after_close', source};
const schedule: EarningsSchedule = {issuer: 'NASDAQ:MSFT', company: 'Synthetic', status: 'confirmed', event, checkedAt: '2026-12-11T00:00:00Z', attemptedAt: '2026-12-11T00:00:00Z', reason: 'Synthetic'};
const row = {assetCategory: 'OPT', conid: '101', symbol: 'MSFT 270115P00010000', underlyingSymbol: 'MSFT', underlyingConid: '1', currency: 'USD', expiry: '20270115', strike: '10', putCall: 'P'};
const now = Date.parse('2026-12-11T03:00:00Z');

test('next confirmed release is compared against each remaining contract, including reschedules and expired holdings', () => {
  assert.equal(evaluateContract({...row, expiry: '20270108'}, schedule, now).status, 'outside_expiry');
  assert.equal(evaluateContract(row, schedule, now).status, 'before_expiry');
  assert.equal(evaluateContract(row, {...schedule, event: {...event, date: '2027-01-20'}}, now).status, 'outside_expiry');
  assert.equal(evaluateContract(row, {...schedule, event: {...event, date: '2027-01-05'}}, now).status, 'before_expiry');
  assert.equal(evaluateContract(row, schedule, Date.parse('2027-01-16T06:00:00Z')).status, 'elapsed');
  assert.equal(evaluateContract({...row, expiry: ''}, schedule, now).status, 'uncertain');
  assert.equal(evaluateContract({...row, expiry: '20270230'}, schedule, now).status, 'uncertain');
  assert.equal(evaluateContract(row, schedule, Date.parse('2027-01-14T06:00:00Z')).status, 'pending');
  for (const status of ['pending', 'cancelled', 'unavailable', 'unsupported'] as const)
    assert.equal(evaluateContract(row, {...schedule, status, event: null, lastKnown: event}, now).status, status);
});

test('same-day release sessions and exact times remain uncertain without a verified contract cutoff; IANA zones handle DST', () => {
  for (const session of ['before_open', 'after_close', 'unspecified'] as const) {
    assert.equal(evaluateContract({...row, expiry: '20270113'}, {...schedule, event: {...event, session}}, now).status, 'uncertain');
  }
  assert.equal(evaluateContract({...row, expiry: '20270113'}, {...schedule, event: {...event, time: '08:00'}}, now).status, 'uncertain');
  assert.equal(evaluateContract(row, schedule, Date.parse('2027-01-13T22:00:00Z')).status, 'uncertain');
  assert.equal(localInstant('2027-01-13', '16:00', 'America/New_York'), Date.parse('2027-01-13T21:00:00Z'));
  assert.equal(localInstant('2027-07-13', '16:00', 'America/New_York'), Date.parse('2027-07-13T20:00:00Z'));
  const pt: Release = {...event, timeZone: 'America/Los_Angeles', time: '13:20', approximate: true};
  assert.deepEqual(releaseWindow(pt), [Date.parse('2027-01-13T21:00:00Z'), Date.parse('2027-01-14T05:00:00Z')]);
  assert.throws(() => localInstant('2027-02-30', '08:00', 'America/New_York'));
});

test('issuer identity requires listing currency, underlying identity and matching unadjusted OCC contract', () => {
  assert.equal(identifyIssuer(row)?.id, 'NASDAQ:MSFT');
  const changes: Row[] = [{currency: 'HKD'}, {underlyingConid: ''}, {symbol: 'MSFT1 270115P00010000'}, {underlyingSymbol: 'AAPL'},
    {strike: '20'}, {expiry: '20270108'}, {putCall: 'C'}, {underlyingCategory: 'IND'}, {symbol: 'UNKNOWN'}];
  for (const change of changes)
    assert.equal(identifyIssuer({...row, ...change}), null);
  assert.equal(officialUrl('MSFT', 'https://news.microsoft.com.evil.test/earnings'), null);
  assert.equal(officialUrl('MSFT', 'http://news.microsoft.com/earnings'), null);
  assert.equal(officialUrl('MSFT', 'https://news.microsoft.com:444/earnings'), null);
});

test('pre-announcement parser separates release date, report period, estimated dates and conference-call time', async () => {
  const msft = await parseNotice('MSFT', syntheticAnnouncement(), syntheticNoticeUrl);
  assert.equal(msft?.event?.date, '2027-01-13'); assert.equal(msft?.event?.session, 'after_close'); assert.equal(msft?.event?.time, null);
  const pdd = '<h1>PDD Holdings to Report Third Quarter 2026 Unaudited Financial Results on November 19, 2026</h1><time datetime="2026-11-12"></time>' +
    '<p>PDD Holdings today announced that it will report its unaudited financial results for the third quarter ended September 30, 2026, before U.S. markets open on Thursday, November 19, 2026.</p>' +
    '<p>The Company’s management will hold an earnings conference call at 7:30 AM ET on November 19, 2026.</p>';
  const notice = await parseNotice('PDD', pdd, 'https://investor.pddholdings.com/news-releases/news-release-details/synthetic');
  assert.equal(notice?.event?.date, '2026-11-19'); assert.equal(notice?.event?.session, 'before_open'); assert.equal(notice?.event?.time, null);
  assert.equal((await parseNotice('PDD', '<h1>News Release</h1>' + pdd, 'https://investor.pddholdings.com/news-releases/news-release-details/synthetic'))?.event?.date, '2026-11-19');
  const nvda = '<h1>NVIDIA Sets Conference Call for Third-Quarter Financial Results</h1><time datetime="2026-10-28"></time>' +
    '<p>NVIDIA will host a conference call on Tuesday, November 17, at 2 p.m. PT (5 p.m. ET) to discuss results for the quarter ended October 25, 2026.</p>' +
    '<p>Ahead of the call, commentary will be posted immediately after the company’s results are publicly announced at approximately 1:20 p.m. PT.</p>';
  const n = await parseNotice('NVDA', nvda, 'https://nvidianews.nvidia.com/news/synthetic');
  assert.equal(n?.event?.date, '2026-11-17'); assert.equal(n?.event?.time, '13:20'); assert.equal(n?.event?.approximate, true);
  assert.equal(await parseNotice('NVDA', nvda.replace('results are publicly announced', 'conference call begins'), 'https://nvidianews.nvidia.com/news/synthetic'), null);
  assert.equal(await parseNotice('MSFT', syntheticAnnouncement().replace('will publish', 'expects to publish'), syntheticNoticeUrl), null);
  assert.equal(await parseNotice('MSFT', syntheticAnnouncement().replace('will publish', 'will publish estimated'), syntheticNoticeUrl), null);
  assert.equal(await parseNotice('MSFT', syntheticAnnouncement().replace('announces quarterly earnings release date', 'announces quarterly results'), syntheticNoticeUrl), null);
  assert.equal(await parseNotice('MSFT', syntheticAnnouncement(), 'https://example.com/earnings'), null);
  const cancelled = syntheticAnnouncement().replace(/<p>[\s\S]*$/, '<p>Microsoft has cancelled the financial results release.</p>');
  assert.equal((await parseNotice('MSFT', cancelled, syntheticNoticeUrl))?.status, 'cancelled');
  const rescheduled = syntheticAnnouncement().replace(/<p>[\s\S]*$/, '<p>Microsoft has postponed its financial results to Wednesday, January 20, 2027.</p>');
  assert.equal((await parseNotice('MSFT', rescheduled, syntheticNoticeUrl))?.event?.date, '2027-01-20');
  const pending = syntheticAnnouncement().replace(/<p>[\s\S]*$/, '<p>The earnings release date is to be confirmed.</p>');
  assert.equal((await parseNotice('MSFT', pending, syntheticNoticeUrl))?.status, 'pending');
});
