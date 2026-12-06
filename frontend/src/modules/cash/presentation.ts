import Decimal from 'decimal.js';
import type {Day} from '@backend/accounting';

const currencyNames: Record<string, string> = {USD: '美元', HKD: '港元', EUR: '欧元', CNY: '人民币', CNH: '离岸人民币', GBP: '英镑', JPY: '日元', SGD: '新加坡元'};

// Display conversion uses the snapshot's rates. The total remains Day.cashBase.
export function cashBalances(day: Pick<Day, 'cash' | 'rates'>, includeZero = false) {
  const order = (currency: string) => ({USD: 0, HKD: 1, EUR: 2}[currency] ?? 3);
  return day.cash.filter(cash => includeZero || !new Decimal(cash.balance).isZero())
    .sort((a, b) => order(a.currency) - order(b.currency) || a.currency.localeCompare(b.currency))
    .map(cash => {
      const rate = cash.currency === 'USD' ? '1' : day.rates[cash.currency];
      const baseValue = rate && new Decimal(rate).isFinite() && new Decimal(rate).gt(0)
        ? new Decimal(cash.balance).times(rate).toFixed() : null;
      return {currency: cash.currency, balance: cash.balance, settled: cash.settled, unsettled: cash.unsettled, name: currencyNames[cash.currency] || '', baseValue};
    });
}
