import type {OptionCurrencyComparison} from '@backend/options-summary';
import {dec, money, signed} from '../shared/ui';

export function CurrencyCash({comparison}: {comparison: OptionCurrencyComparison | null | undefined}) {
  return <section className="currency-cash" aria-labelledby="currency-cash-title">
    <h3 id="currency-cash-title" title="差额按同一日报的已结算现金减去卖 Put 全额接货预留计算">原币现金对照</h3>
    {!comparison ? <p className="currency-cash-issue">原币现金对照暂不可用</p> : <>
      {comparison.issue && <p className="currency-cash-issue">{comparison.issue}</p>}
      {comparison.rows.length > 0 && <table className="currency-cash-table">
        <thead><tr><th scope="col">币种</th><th scope="col">已结算现金</th><th scope="col">Put 接货预留</th><th scope="col">差额</th></tr></thead>
        <tbody>{comparison.rows.map(row => <tr key={row.currency}>
          <th scope="row">{row.currency}</th>
          <td><span className="currency-cash-label">已结算现金</span><span>{row.settled === null ? '—' : money(row.settled)}</span></td>
          <td><span className="currency-cash-label">Put 接货预留</span><span>{row.putReserve === null ? '—' : money(row.putReserve)}</span></td>
          <td><span className="currency-cash-label">差额</span><span className="currency-cash-difference">
            {row.difference === null ? <strong className="currency-cash-issue">待核对</strong> :
              <strong className={dec(row.difference).lt(0) ? 'currency-cash-negative' : ''}>{signed(row.difference)}</strong>}
            {row.issue && <small className="currency-cash-issue">{row.issue}</small>}
          </span></td>
        </tr>)}</tbody>
      </table>}
    </>}
  </section>;
}
