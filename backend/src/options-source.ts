import {parseSource, type Row} from './accounting';

// Existing snapshots omit SecuritiesInfo and FX executions. Read these only
// from the original, hash-verified reports; never modify the published ledger.
export async function readOptionSource(bytes: Uint8Array, name: string, expectedHash: string, asOf: string, openingDate?: string) {
  const parsed = await parseSource(bytes, name);
  if (parsed.hash !== expectedHash) throw Error('期权原始报表校验失败');
  const trades: Row[] = [], instruments: Row[] = [];
  for (const statement of parsed.statements) {
    const raw = (statement.node.Trades as {Trade?: Row[] | Row})?.Trade;
    for (const trade of raw ? Array.isArray(raw) ? raw : [raw] : []) {
      if (trade.assetCategory === 'CASH') trades.push(trade);
    }
  }
  const fields = 'conid assetCategory subCategory symbol description currency underlyingConid underlyingSymbol multiplier strike expiry putCall underlyingCategory settlementPolicyMethod listingExchange underlyingListingExchange'.split(' ');
  for (const statement of parsed.statements.filter(s => s.date === asOf)) {
    for (const row of statement.instruments || []) {
      instruments.push(Object.fromEntries(fields.map(field => [field, row[field] || ''])));
    }
  }
  const first = parsed.statements.find(statement => statement.date === openingDate);
  const value = (first?.node.ChangeInNAV as Row | undefined)?.startingValue;
  const openingNav = typeof value === 'string' && value !== '' ? value : null;
  return {trades, instruments, openingNav};
}
