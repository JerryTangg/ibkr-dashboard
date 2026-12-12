import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {parseSource, replay} from '../../backend/src/accounting';

export function earningsXml() {
  const contracts = ['20270108', '20270115'].map((expiry, i) => `conid="${101 + i}" assetCategory="OPT" symbol="MSFT ${expiry.slice(2)}P00010000" currency="USD" multiplier="100" underlyingConid="1" underlyingSymbol="MSFT" putCall="P" strike="10" expiry="${expiry}"`);
  const days = ['20261210', '20261211'].map((day, i) => `<FlexStatement accountId="SYNTHETIC-EARNINGS" fromDate="${day}" toDate="${day}">
    <AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/>
    <CashReport><CashReportCurrency currency="USD" levelOfDetail="Currency" startingCash="9801" endingCash="${i ? 10200 : 9801}" endingSettledCash="${i ? 10200 : 9801}"/></CashReport>
    <OpenPositions>${i ? contracts.map((c, j) => `<OpenPosition ${c} levelOfDetail="SUMMARY" position="-1" markPrice="${j ? 1.69 : 1.5}" positionValue="${j ? -169 : -150}" costBasisMoney="${j ? -200 : -199}" fifoPnlUnrealized="${j ? 31 : 49}" fxRateToBase="1"/>`).join('') : ''}</OpenPositions>
    <Trades>${i ? contracts.map((c, j) => `<Trade ${c} tradeID="${11 + j}" tradeDate="${day}" reportDate="${day}" dateTime="${day};120000" settleDateTarget="${day}" transactionType="ExchTrade" levelOfDetail="EXECUTION" quantity="-1" tradePrice="2" proceeds="200" ibCommission="${j ? 0 : -1}" ibCommissionCurrency="USD" taxes="0" netCash="${j ? 200 : 199}" fifoPnlRealized="0" openCloseIndicator="O" buySell="SELL"/>`).join('') : ''}</Trades>
    <CashTransactions/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${day}" total="${i ? 9881 : 9801}" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase>
    <ChangeInNAV startingValue="9801" endingValue="${i ? 9881 : 9801}" twr="${i ? 80 / 9801 * 100 : 0}" depositsWithdrawals="0"/>
    <SecuritiesInfo>${contracts.map(c => `<SecurityInfo ${c} underlyingCategory="STK" settlementPolicyMethod="Delivery"/>`).join('')}</SecuritiesInfo>
    <OptionEAE/><Transfers/><CorporateActions/><ConversionRates/><FIFOPerformanceSummaryInBase/>
  </FlexStatement>`);
  return '<FlexQueryResponse><FlexStatements>' + days.join('') + '</FlexStatements></FlexQueryResponse>';
}

// This HTML is deliberately synthetic, including the future date. It is not a
// copy of a Microsoft notice and must never be used as a production source.
export function syntheticAnnouncement(date = 'January 13, 2027', session = 'after the close of the market') {
  return `<h1>Microsoft announces quarterly earnings release date</h1><time datetime="2026-12-10">December 10, 2026</time>
    <p>Microsoft Corp. will publish fiscal year 2027 second-quarter financial results ${session} on Wednesday, ${date}.</p>
    <p>The conference call will begin at 5:30 p.m. ET on January 13, 2027.</p>`;
}
export const syntheticNoticeUrl = 'https://news.microsoft.com/source/2026/12/10/microsoft-announces-quarterly-earnings-release-date/';

export async function createEarningsFixture(options: {origin?: string; outbound?: (request: Request) => Response | Promise<Response>; entryPoint?: string; port?: number; xml?: string} = {}) {
  const origin = options.origin || 'https://earnings.test';
  const built = await build({entryPoints: [options.entryPoint || 'backend/src/index.ts'], bundle: true, write: false, format: 'esm',
    platform: 'node', external: ['cloudflare:workers', 'node:*']});
  const mf = new Miniflare({modules: true, script: built.outputFiles[0].text, compatibilityDate: '2026-05-15',
    compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], r2Buckets: ['BUCKET'], bindings: {APP_ORIGIN: origin},
    ...(options.port ? {host: '127.0.0.1', port: options.port} : {}),
    outboundService: options.outbound || (() => {throw Error('No real upstream in synthetic fixture');})});
  try {
    const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('BUCKET');
    for (const file of (await readdir('drizzle')).filter(f => f.endsWith('.sql')).sort()) {
      const sql = await readFile('drizzle/' + file, 'utf8');
      await db.batch(sql.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    }
    const owner = 'synthetic-earnings-owner', token = 'b'.repeat(64);
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner, 'unused', 'unused', 'Synthetic?', 'v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)')
      .bind(createHash('sha256').update(token).digest('hex'), owner, 'v', Date.now(), Date.now()).run();
    const xml = options.xml || earningsXml(), source = await parseSource(new TextEncoder().encode(xml), 'synthetic-earnings.xml');
    const data = replay([source]); assert.equal(data.status, 'passed');
    const sourceKey = 'sources/' + source.hash + '.xml'; await bucket.put(sourceKey, xml);
    await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(source.hash, source.name, source.size, sourceKey, 'now').run();
    await bucket.put('earnings.json', JSON.stringify(data));
    await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)')
      .bind('earnings', 'earnings.json', data.period[1], data.version, 'now', JSON.stringify([source.hash])).run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','earnings')").run();
    const headers = {'oai-authenticated-user-id': owner, cookie: '__Host-fomo_access=' + token};
    return {mf, db, bucket, data, headers, origin, get: (path: string, extra = {}) => mf.dispatchFetch(origin + '/api/v1/' + path, {headers: {...headers, ...extra}})};
  } catch (error) {await mf.dispose(); throw error;}
}
