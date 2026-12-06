import {useId} from 'react';
import {ArrowRight} from 'lucide-react';
import type {Day} from '@backend/accounting';
import {Button} from '../shared/controls';
import {dec, money} from '../shared/ui';
import {cashBalances} from './presentation';
import './cash.css';

export function CashBalances({latest, onActivity}: {
  latest: Day; onActivity: () => void;
}) {
  const headingId = useId();
  const balances = cashBalances(latest);
  return <section className="cash-balances" aria-labelledby={headingId}>
    <div className="cash-balances-heading">
      <h2 id={headingId}>现金余额</h2>
      <Button variant="ghost" size="small" onClick={onActivity}>
        资金流水<ArrowRight size={15}/>
      </Button>
    </div>
    {(balances.length > 0 || !dec(latest.cashBase).isZero()) && <table className="cash-balance-table" aria-label="分币种现金余额">
      <thead><tr><th scope="col">币种</th><th scope="col">现金余额</th><th scope="col">折合 USD</th></tr></thead>
      <tbody>{balances.map(cash => <tr key={cash.currency}>
        <th scope="row"><span>{cash.currency}</span><small>{cash.name}</small></th>
        <td>{money(cash.balance)}</td>
        <td title={cash.baseValue === null ? '缺少该币种汇率' : undefined}>{cash.baseValue === null ? '—' : money(cash.baseValue)}</td>
      </tr>)}</tbody>
      {!dec(latest.cashBase).isZero() && <tfoot><tr><th scope="row" colSpan={2}>现金总额 <span>折合 USD</span></th><td>{money(latest.cashBase)}</td></tr></tfoot>}
    </table>}
    {!balances.length && <p className="cash-balances-empty">暂无非零现金余额</p>}
  </section>;
}
