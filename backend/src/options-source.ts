import {XMLParser} from 'fast-xml-parser';
import {parseSource, type Row} from './accounting';

// Existing snapshots omit SecuritiesInfo and FX executions. Read these only
// from the original, hash-verified reports; never modify the published ledger.
export async function readOptionSource(bytes: Uint8Array, name: string, expectedHash: string, asOf: string) {
  const parsed = await parseSource(bytes, name);
  if (parsed.hash !== expectedHash) throw Error('期权原始报表校验失败');
  const trades: Row[] = [], instruments: Row[] = [];
  for (const statement of parsed.statements) {
    const raw = (statement.node.Trades as {Trade?: Row[] | Row})?.Trade;
    for (const trade of raw ? Array.isArray(raw) ? raw : [raw] : []) {
      if (trade.assetCategory === 'CASH') trades.push(trade);
    }
  }
  const parser = new XMLParser({ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false});
  const fields = 'conid assetCategory subCategory symbol description currency underlyingConid underlyingSymbol multiplier strike expiry putCall underlyingCategory settlementPolicyMethod'.split(' ');
  for (const match of new TextDecoder().decode(bytes).matchAll(/<FlexStatement\s[\s\S]*?<\/FlexStatement>/g)) {
    // Parse only the required day again for its instrument table.
    if (!new RegExp(`\\btoDate=["']${asOf}["']`).test(match[0].slice(0, match[0].indexOf('>')))) continue;
    const node = parser.parse(match[0]).FlexStatement;
    const raw = node.SecuritiesInfo?.SecurityInfo;
    for (const row of raw ? Array.isArray(raw) ? raw : [raw] : []) {
      if (row.assetCategory === 'OPT') instruments.push(Object.fromEntries(fields.map(field => [field, row[field] || ''])));
    }
  }
  return {trades, instruments};
}
