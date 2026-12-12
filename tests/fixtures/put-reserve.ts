import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {parseSource, replay} from '../../backend/src/accounting';
import {cashXml} from './ledger';

// Synthetic options on two stocks, priced in USD and HKD. No runtime credentials or local DB.
function reserveXml(missing: boolean) {
  const us = 'conid="101" assetCategory="OPT" symbol="TEST 261218P00010000" currency="USD" multiplier="100" underlyingConid="1" underlyingSymbol="TEST" putCall="P" strike="10" expiry="20261218"';
  const hk = 'conid="102" assetCategory="OPT" symbol="MOCK-P20" currency="HKD" multiplier="200" underlyingConid="2" underlyingSymbol="MOCK" putCall="P" strike="20" expiry="20270115"';
  const security = (contract: string) => `<SecurityInfo ${contract} underlyingCategory="STK" settlementPolicyMethod="Delivery"/>`;
  const trade = (contract: string, id: number, price: number, fee: number, currency: string) =>
    `<Trade ${contract} tradeID="${id}" tradeDate="20261209" reportDate="20261209" dateTime="20261209;120000" settleDateTarget="20261209" transactionType="ExchTrade" levelOfDetail="EXECUTION" quantity="-1" tradePrice="${price}" proceeds="200" ibCommission="${fee}" ibCommissionCurrency="${currency}" taxes="0" netCash="${200 + fee}" fifoPnlRealized="0" openCloseIndicator="O" buySell="SELL"/>`;
  const position = (contract: string, price: string, value: number, cost: number, fx: string) =>
    `<OpenPosition ${contract} levelOfDetail="SUMMARY" position="-1" markPrice="${price}" positionValue="${value}" costBasisMoney="${cost}" fifoPnlUnrealized="${value - cost}" fxRateToBase="${fx}"/>`;
  const cash = (currency: string, start: number, end: number) =>
    `<CashReportCurrency currency="${currency}" levelOfDetail="Currency" startingCash="${start}" endingCash="${end}" endingSettledCash="${end}"/>`;
  const days = ['20261208','20261209'].map((date, i) => `<FlexStatement accountId="SYNTHETIC" fromDate="${date}" toDate="${date}">
    <AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/>
    <CashReport>${cash('USD',9875,i ? 10074 : 9875)}${cash('HKD',800,i ? 1000 : 800)}</CashReport>
    <OpenPositions>${i ? position(us,'1.5',-150,-199,'1') + position(hk,'1',-200,-200,'0.125') : ''}</OpenPositions>
    <Trades>${i ? trade(us,11,2,-1,'USD') + trade(hk,12,1,0,'HKD') : ''}</Trades><CashTransactions/>
    <EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${date}" total="${i ? 10024 : 9975}" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase>
    <ChangeInNAV startingValue="9975" endingValue="${i ? 10024 : 9975}" twr="${i ? 49 / 9975 * 100 : 0}" depositsWithdrawals="0"/>
    <ConversionRates><ConversionRate fromCurrency="HKD" toCurrency="USD" rate="0.125"/></ConversionRates>
    <SecuritiesInfo>${security(us)}${!i || !missing ? security(hk) : ''}</SecuritiesInfo>
    <OptionEAE/><Transfers/><CorporateActions/><FIFOPerformanceSummaryInBase/></FlexStatement>`);
  return '<FlexQueryResponse><FlexStatements>' + days.join('') + '</FlexStatements></FlexQueryResponse>';
}

export async function createReserveFixture(origin = 'https://fixture.test') {
  const worker = await build({entryPoints:['backend/src/index.ts'], bundle:true, write:false, format:'esm',
    platform:'node', external:['cloudflare:workers','node:*']});
  const mf = new Miniflare({modules:true, script:worker.outputFiles[0].text, compatibilityDate:'2026-05-15',
    compatibilityFlags:['nodejs_compat'], d1Databases:['DB'], r2Buckets:['BUCKET'], bindings:{APP_ORIGIN:origin},
    outboundService:() => {throw Error('Synthetic reserve fixture cannot make external requests');}});
  try {
    const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('BUCKET');
    for (const file of (await readdir('drizzle')).filter(f => f.endsWith('.sql')).sort()) {
      const sql = await readFile('drizzle/' + file,'utf8');
      await db.batch(sql.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    }
    const owner = 'synthetic-owner', token = 'e'.repeat(64);
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)')
      .bind(createHash('sha256').update(token).digest('hex'),owner,'v',Date.now(),Date.now()).run();
    const twin = reserveXml(false).replaceAll('underlyingSymbol="MOCK"', 'underlyingSymbol="TEST"')
      .replaceAll('strike="20"', 'strike="10"').replaceAll('expiry="20270115"', 'expiry="20261218"');
    const long = reserveXml(true).replaceAll('underlyingSymbol="MOCK"', 'underlyingSymbol="SYNTHETICLONGUNDERLYINGFORNARROWSCREEN"');
    for (const [id,xml] of [['ready',reserveXml(false)], ['review',reserveXml(true)], ['twin',twin], ['long',long], ['empty',cashXml('20261209')]]) {
      const source = await parseSource(new TextEncoder().encode(xml),'synthetic.xml');
      const data = replay([source]);
      assert.equal(data.status,'passed','synthetic fixture reconciles');
      const key = 'sources/' + source.hash + '.xml';
      await bucket.put(key,xml);
      await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(source.hash,source.name,source.size,key,'now').run();
      await bucket.put(id + '.json',JSON.stringify(data));
      await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)')
        .bind(id,id + '.json',data.period[1],data.version,'now',JSON.stringify([source.hash])).run();
    }
    const activate = (id: 'ready'|'review'|'twin'|'long'|'empty') => db.prepare("INSERT OR REPLACE INTO app_state VALUES('active_snapshot',?)").bind(id).run();
    await activate('ready');
    const headers = {'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access=' + token};
    return {mf,db,bucket,headers,activate, get:(path: string) => mf.dispatchFetch(origin + '/api/v1/' + path,{headers})};
  } catch (error) {await mf.dispose(); throw error;}
}
