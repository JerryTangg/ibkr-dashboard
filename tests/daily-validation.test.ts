import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource, replay} from '../backend/src/accounting';
import {cashXml} from './fixtures/ledger';

const parse = (xml: string) => parseSource(new TextEncoder().encode(xml), 'synthetic.xml');
const zeroTrades = [1, -1].map((q, i) => `<Trade conid="1" assetCategory="STK" symbol="TEST" currency="USD" multiplier="1" tradeID="${i + 1}" tradeDate="20261102" reportDate="20261102" dateTime="20261102;12000${i}" settleDateTarget="20261102" transactionType="ExchTrade" levelOfDetail="EXECUTION" quantity="${q}" tradePrice="1" proceeds="${-q}" ibCommission="0" ibCommissionCurrency="USD" taxes="0" netCash="${-q}" fifoPnlRealized="0" openCloseIndicator="${i ? 'C' : 'O'}"/>`).join('');
const tradedXml = cashXml().replace('<Trades/>', `<Trades>${zeroTrades}</Trades>`);
test('contradictory daily cash and NAV rows are quarantined in either order before compaction and on archive replay', async () => {
  for (const [tag, field, replacement] of [['CashReportCurrency', 'endingCash', '980'], ['EquitySummaryByReportDateInBase', 'total', '980']]) {
    const original = cashXml().match(new RegExp(`<${tag} [^>]+/>`))![0];
    const conflict = original.replace(`${field}="100"`, `${field}="${replacement}"`);
    for (const pair of [original + conflict, conflict + original]) {
      await assert.rejects(parse(cashXml().replace(original, pair)), {code: 'DAILY_ROW_CONFLICT'});
      const source = await parse(cashXml());
      const n = source.statements[0].node as Record<string, any>;
      const section = tag === 'CashReportCurrency' ? 'CashReport' : 'EquitySummaryInBase';
      const row = n[section][tag][0];
      n[section][tag] = pair.startsWith(conflict) ? [{...row, [field]: replacement}, row] : [row, {...row, [field]: replacement}];
      assert.throws(() => replay([source]), {code: 'DAILY_ROW_CONFLICT'});
    }
  }
});

test('security execution PNL requires original evidence in XML and archived statements', async () => {
  assert.equal(replay([await parse(tradedXml)]).status, 'passed');
  for (const [value, code] of [[undefined, 'MISSING_EXECUTION_PNL'], ['', 'MISSING_EXECUTION_PNL'], ['  ', 'MISSING_EXECUTION_PNL'], ['NaN', 'INVALID_EXECUTION_PNL'], ['Infinity', 'INVALID_EXECUTION_PNL'], ['bad', 'INVALID_EXECUTION_PNL']] as const) {
    for (const all of [false, true]) {
      const invalid = all ? tradedXml.replaceAll('fifoPnlRealized="0"', value === undefined ? '' : `fifoPnlRealized="${value}"`) : tradedXml.replace('fifoPnlRealized="0"', value === undefined ? '' : `fifoPnlRealized="${value}"`);
      await assert.rejects(parse(invalid), {code});
      const archived = await parse(tradedXml), trades = (archived.statements[0].node.Trades as any).Trade;
      for (const trade of all ? trades : trades.slice(0, 1)) {
        if (value === undefined) delete trade.fifoPnlRealized; else trade.fifoPnlRealized = value;
      }
      assert.throws(() => replay([archived]), {code});
    }
  }
  for (const value of ['0', '0.00', '-0.00']) assert.equal(replay([await parse(tradedXml.replaceAll('fifoPnlRealized="0"', `fifoPnlRealized="${value}"`))]).status, 'passed');
  assert.equal(replay([await parse(tradedXml.replace('fifoPnlRealized="0"', 'fifoPnlRealized="-1"'))]).status, 'quarantined');
});

test('daily calendar dates and supported TWR are validated before publication and on replay', async () => {
  for (const date of ['20261301', '20260229', '20261131']) {
    await assert.rejects(parse(cashXml(date)), {code: 'INVALID_DAILY_DATE'});
    const source = await parse(cashXml()); source.statements[0].date = date;
    assert.throws(() => replay([source]), {code: 'INVALID_DAILY_DATE'});
  }
  for (const date of ['20240229', '20261107']) assert.equal(replay([await parse(cashXml(date))]).status, 'passed');
  for (const [value, code] of [['', 'MISSING_DAILY_TWR'], [' ', 'MISSING_DAILY_TWR'], ['NaN', 'INVALID_DAILY_TWR'], ['-100.0001', 'UNSUPPORTED_DAILY_TWR']] as const) {
    await assert.rejects(parse(cashXml().replace('twr="0"', `twr="${value}"`)), {code});
    const source = await parse(cashXml()); (source.statements[0].node.ChangeInNAV as any).twr = value;
    assert.throws(() => replay([source]), {code});
  }
  for (const value of ['-100', '0', '100000']) assert.equal(replay([await parse(cashXml().replace('twr="0"', `twr="${value}"`))]).status, 'passed');
  await assert.rejects(parse(tradedXml.replace('settleDateTarget="20261102"', 'settleDateTarget="20260230"')), {code: 'INVALID_DAILY_DATE'});
  const a = await parse(cashXml('20261102')), b = await parse(cashXml('20261104'));
  assert.throws(() => replay([a, b]), {code: 'DATE_GAP'});
});

test('implicit and explicit same-day FX dates overlap, but other days and rates still conflict', async () => {
  const fx=(day:string,rate='0.125')=>`<ConversionRate fromCurrency="HKD" toCurrency="USD" rate="${rate}" ${day?'reportDate="'+day+'"':''}/>`;
  const xml=(rates:string)=>cashXml().replace('<ConversionRates/>','<ConversionRates>'+rates+'</ConversionRates>');
  const implicit=await parse(xml(fx(''))), dated=await parse(xml(fx('20261102')));
  for (const sources of [[implicit,dated],[dated,implicit]]) {
    const result=replay(sources);
    assert.equal(result.status,'passed');
    assert.equal(result.days.length,1);
    assert.equal(result.days[0].rates.HKD,'0.125');
  }
  for (const different of [fx('20261030'),fx('20261102','0.124')]) {
    const other=await parse(xml(different));
    assert.throws(()=>replay([implicit,other]),{code:'OVERLAP_CONFLICT'});
  }
  await assert.rejects(parse(xml(fx('')+fx('20261102'))),{code:'DAILY_ROW_DUPLICATE'});
});
