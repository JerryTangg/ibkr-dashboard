import {createEarningsFixture} from './option-earnings';

export function strikeDistanceXml(includeStock = true, count = 2) {
  const stock = 'conid="1" assetCategory="STK" subCategory="COMMON" symbol="MSFT" currency="USD" multiplier="1"';
  const contracts = Array.from({length: count}, (_, i) => i === 0 ? '20261218' : i === 1 ? '20270115' : '202702' + String(i - 1).padStart(2, '0')).map((expiry, i) => `conid="${101 + i}" assetCategory="OPT" subCategory="P" symbol="MSFT ${expiry.slice(2)}${i === 1 ? 'C' : 'P'}00100000" currency="USD" multiplier="100" underlyingConid="1" underlyingSymbol="MSFT" putCall="${i === 1 ? 'C' : 'P'}" strike="100" expiry="${expiry}"`);
  const days = ['20261208', '20261209'].map((day, i) => `<FlexStatement accountId="SYNTHETIC-DISTANCE" fromDate="${day}" toDate="${day}">
    <AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/>
    <CashReport><CashReportCurrency currency="USD" levelOfDetail="Currency" startingCash="18100" endingCash="${i ? 18699 : 18100}" endingSettledCash="${i ? 18699 : 18100}"/></CashReport>
    <OpenPositions>${i ? `<OpenPosition ${stock} levelOfDetail="SUMMARY" position="1" markPrice="104" positionValue="104" costBasisMoney="100" fifoPnlUnrealized="4" fxRateToBase="1"/>` + contracts.map((c, j) => `<OpenPosition ${c} levelOfDetail="SUMMARY" position="-1" markPrice="${j ? 5 : 1.5}" positionValue="${j ? -500 : -150}" costBasisMoney="${j ? -500 : -199}" fifoPnlUnrealized="${j ? 0 : 49}" fxRateToBase="1"/>`).join('') : ''}</OpenPositions>
    <Trades>${i ? `<Trade ${stock} tradeID="10" tradeDate="${day}" reportDate="${day}" dateTime="${day};120000" settleDateTarget="${day}" transactionType="ExchTrade" levelOfDetail="EXECUTION" quantity="1" tradePrice="100" proceeds="-100" ibCommission="0" ibCommissionCurrency="USD" taxes="0" netCash="-100" fifoPnlRealized="0" openCloseIndicator="O" buySell="BUY"/>` + contracts.map((c, j) => `<Trade ${c} tradeID="${11 + j}" tradeDate="${day}" reportDate="${day}" dateTime="${day};120000" settleDateTarget="${day}" transactionType="ExchTrade" levelOfDetail="EXECUTION" quantity="-1" tradePrice="${j ? 5 : 2}" proceeds="${j ? 500 : 200}" ibCommission="${j ? 0 : -1}" ibCommissionCurrency="USD" taxes="0" netCash="${j ? 500 : 199}" fifoPnlRealized="0" openCloseIndicator="O" buySell="SELL"/>`).join('') : ''}</Trades>
    <CashTransactions/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${day}" total="${i ? 18153 : 18100}" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase>
    <ChangeInNAV startingValue="18100" endingValue="${i ? 18153 : 18100}" twr="${i ? 53 / 18100 * 100 : 0}" depositsWithdrawals="0"/>
    <SecuritiesInfo><SecurityInfo ${stock} listingExchange="NASDAQ"/>${contracts.map(c => `<SecurityInfo ${c} underlyingCategory="STK" underlyingListingExchange="NASDAQ" settlementPolicyMethod="Delivery"/>`).join('')}</SecuritiesInfo>
    <OptionEAE/><Transfers/><CorporateActions/><ConversionRates/><FIFOPerformanceSummaryInBase/>
  </FlexStatement>`);
  let xml = '<FlexQueryResponse><FlexStatements>' + days.join('') + '</FlexStatements></FlexQueryResponse>';
  if (!includeStock) xml = xml.replace(/<OpenPosition conid="1" [^>]+\/>/g, '').replace(/<Trade conid="1" [^>]+\/>/g, '')
    .replaceAll('18699', '18799').replaceAll('18153', '18149').replaceAll(String(53 / 18100 * 100), String(49 / 18100 * 100));
  if (count > 2) xml = xml.replaceAll(includeStock ? '18699' : '18799', String((includeStock ? 18699 : 18799) + (count - 2) * 500));
  return xml;
}
export const distanceSnapshotId = '11111111-1111-4111-8111-111111111111';
export async function createStrikeDistanceFixture(options: Parameters<typeof createEarningsFixture>[0] & {includeStock?: boolean} = {}) {
  const fixture = await createEarningsFixture({...options, xml: options.xml || strikeDistanceXml(options.includeStock)});
  await fixture.db.prepare('UPDATE snapshots SET id=? WHERE id=?').bind(distanceSnapshotId, 'earnings').run();
  await fixture.db.prepare("UPDATE app_state SET value=? WHERE key='active_snapshot'").bind(distanceSnapshotId).run();
  return {...fixture, snapshotId: distanceSnapshotId};
}
