import {bindings} from '../storage/bindings';
import type {EarningsSchedule} from './types';

export async function nextEarningsRevision(ticker: string, floor=0) {
  const row=await bindings().db.prepare(`INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=MAX(CAST(value AS INTEGER),?)+1 RETURNING value`)
    .bind('option-earnings:sequence:'+ticker,String(floor+1),floor).first<{value:string}>();
  if(!row||!Number.isSafeInteger(Number(row.value)))throw Error('EARNINGS_REVISION_UNAVAILABLE');
  return Number(row.value);
}
export async function commitEarningsSchedule(ticker: string, next: EarningsSchedule) {
  const db = bindings().db, key = 'option-earnings:v1:' + ticker;
  if (!Number.isSafeInteger(next.sourceRevision) || next.sourceRevision! < 1) throw Error('EARNINGS_REVISION_UNAVAILABLE');
  // The cache can change during the source request. Merge and archive only
  // the exact record replaced by this batch, re-reading after a lost race.
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value: string}>();
    let old: EarningsSchedule | undefined;
    try {old = row ? JSON.parse(row.value) : undefined;} catch { /* Replace a malformed cache only if it is unchanged. */ }
    if (old && (old.sourceRevision ?? 0) >= next.sourceRevision!) return old;
    const merged = {...next};
    if (old && !next.event) {
      const lastKnown = old.event ?? old.lastKnown;
      if (lastKnown && (next.status === 'unavailable' || !next.lastKnown)) merged.lastKnown = lastKnown;
      if (next.status === 'unavailable') merged.checkedAt = old.checkedAt;
    }
    const statements = [];
    if (row && old?.event && old.event.source.hash !== next.event?.source.hash) {
      statements.push(db.prepare('INSERT OR IGNORE INTO app_state(key,value) SELECT ?,value FROM app_state WHERE key=? AND value=?')
        .bind(key + ':revision:' + old.event.source.hash, key, row.value));
    }
    const value = JSON.stringify(merged);
    statements.push(row
      ? db.prepare('UPDATE app_state SET value=? WHERE key=? AND value=?').bind(value, key, row.value)
      : db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(key, value));
    const results = await db.batch(statements);
    if (results.at(-1)!.meta.changes) return merged;
  }
  throw Error('EARNINGS_CACHE_UNAVAILABLE');
}
