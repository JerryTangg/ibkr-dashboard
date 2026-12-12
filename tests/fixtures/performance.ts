import {calendarDay,dateAt} from '../../backend/src/performance-dates';
import {cashXml} from './ledger';

export function weekendStatements() {
  const statements: string[] = []; let balance = 110;
  for (let day = calendarDay('20260102'); day <= calendarDay('20260204'); day++) {
    if ([0, 6].includes(new Date(day * 86400000).getUTCDay())) continue;
    const date = dateAt(day), start = balance, deposit = date === '20260105' ? 100 : 0, dividend = date === '20260204' ? 20 : 0;
    balance += deposit + dividend;
    const cash = deposit || dividend ? `<CashTransaction transactionID="${date}" currency="USD" amount="${deposit || dividend}" settleDate="${date}" reportDate="${date}" type="${deposit ? 'Deposits/Withdrawals' : 'Dividends'}"/>` : '';
    const xml = cashXml(date, String(deposit), cash).replace(/startingCash="100"/, `startingCash="${start}"`).replace(/endingCash="100"/, `endingCash="${balance}"`).replace(/endingSettledCash="100"/, `endingSettledCash="${balance}"`).replace(/total="100"/, `total="${balance}"`).replace(/startingValue="100"/, `startingValue="${start}"`).replace(/endingValue="100"/, `endingValue="${balance}"`);
    statements.push(xml.match(/<FlexStatement [\s\S]*<\/FlexStatement>/)![0]);
  }
  return statements;
}
