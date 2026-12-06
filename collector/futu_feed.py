"""Existing Futu quote entitlements only. No trade context or entitlement purchase."""
from datetime import datetime
from decimal import Decimal
import socket
from common import Feed, futu_time, point


class FutuFeed(Feed):
    def run(self):
        from futu import OpenQuoteContext, StockQuoteHandlerBase, OrderBookHandlerBase, RET_OK, SubType, SysConfig
        from futu.common.constant import UserInfoField
        SysConfig.enable_console_log(False)
        SysConfig.set_all_thread_daemon(True)
        SysConfig.set_client_info('private-portfolio-quotes', 1)
        owner = self
        codes = {}

        class Quotes(StockQuoteHandlerBase):
            def on_recv_rsp(self, rsp):
                ret, data = super().on_recv_rsp(rsp)
                if ret == RET_OK:
                    owner.on_quotes(data.to_dict('records'), codes)
                return ret, data

        class Books(OrderBookHandlerBase):
            def on_recv_rsp(self, rsp):
                ret, data = super().on_recv_rsp(rsp)
                if ret == RET_OK:
                    owner.on_book(data, codes)
                return ret, data

        while not self.stop.is_set():
            ctx = None
            try:
                with socket.create_connection(('127.0.0.1', 11111), timeout=3):
                    pass
                self.reset()
                codes.clear()
                ctx = OpenQuoteContext(host='127.0.0.1', port=11111)
                ctx.set_handler(Quotes())
                ctx.set_handler(Books())
                ret, rights = ctx.get_user_info(info_field=[UserInfoField.QOTRIGHT])
                if ret != RET_OK:
                    raise RuntimeError('rights unavailable')
                chains = {}
                for i in self.instruments:
                    q = self.quotes[i['conid']]
                    if i['currency'] not in ('USD', 'HKD') or i['assetCategory'] not in ('STK', 'OPT'):
                        q['error'] = '未支持的市场或证券类型'; continue
                    hk = i['currency'] == 'HKD'
                    right_key = ('hk_option_qot_right' if hk else 'us_option_qot_right') if i['assetCategory'] == 'OPT' else ('hk_qot_right' if hk else 'us_qot_right')
                    right = rights.get(right_key)
                    if right not in ('LV1', 'LV2', 'LV3'):
                        q['error'] = '缺少该市场的实时 API 行情权限'; continue
                    symbol = i['underlyingSymbol'] if i['assetCategory'] == 'OPT' else i['symbol']
                    code = ('HK.' + symbol.zfill(5)) if hk else ('US.' + symbol)
                    if i['assetCategory'] == 'OPT':
                        expiry = datetime.strptime(i['expiry'].replace('-', ''), '%Y%m%d').date().isoformat()
                        key = (code, expiry)
                        if key not in chains:
                            chains[key] = ctx.get_option_chain(code, start=expiry, end=expiry)
                        ret, rows = chains[key]
                        if ret != RET_OK:
                            q['error'] = '期权链读取失败或无权限'; continue
                        matches = [r for r in rows.to_dict('records') if r['stock_owner'] == code
                                   and str(r['strike_time'])[:10] == expiry
                                   and r['option_type'] == {'C': 'CALL', 'P': 'PUT'}.get(i['putCall'])
                                   and Decimal(str(r['strike_price'])) == Decimal(i['strike'])
                                   and Decimal(str(r['lot_size'])) == Decimal(i['multiplier'])]
                        if len(matches) != 1:
                            q['error'] = '无法唯一核实期权代码和合约乘数'; continue
                        code = matches[0]['code']
                    codes[code] = i['conid']
                    q.update(sourceCode=code, mode='realtime', error=None)
                    ret, _ = ctx.subscribe([code], [SubType.QUOTE], is_first_push=True, subscribe_push=True)
                    if ret != RET_OK:
                        q['error'] = '实时行情订阅请求被拒绝'; continue
                    # This uses the existing entitlement; subscribe() cannot buy a plan.
                    ctx.subscribe([code], [SubType.ORDER_BOOK], is_first_push=True, subscribe_push=True)
                    ret, rows = ctx.get_stock_quote([code])
                    if ret == RET_OK:
                        self.on_quotes(rows.to_dict('records'), codes)
                    ret, book = ctx.get_order_book(code, num=1)
                    if ret == RET_OK:
                        self.on_book(book, codes)
                while not self.stop.is_set():
                    ret, state = ctx.get_global_state()
                    if ret != RET_OK or not state.get('qot_logined'):
                        raise RuntimeError('quote gateway offline')
                    with self.lock:
                        for q in self.quotes.values():
                            state_value = state.get('market_hk' if q['sourceCode'].startswith('HK.') else 'market_us')
                            q['market'] = ('open' if state_value in ('MORNING', 'AFTERNOON') else
                                           'closed' if state_value in ('CLOSED', 'REST', 'PRE_MARKET_BEGIN', 'PRE_MARKET_END', 'AFTER_HOURS_BEGIN', 'AFTER_HOURS_END', 'NIGHT_OPEN', 'NIGHT_END') else 'unknown')
                    self.status(True, '已连接 · 按现有行情权限取价')
                    self.stop.wait(15)
            except Exception as exc:
                self.status(False, '富途连接暂不可用：' + type(exc).__name__)
            finally:
                if ctx:
                    ctx.close()
            self.stop.wait(10)

    def on_quotes(self, rows, codes):
        with self.lock:
            for row in rows:
                code = row.get('code')
                if code not in codes:
                    continue
                at = futu_time(str(row.get('data_date', '')) + ' ' + str(row.get('data_time', '')), code)
                if at:
                    self.quotes[codes[code]]['last'] = point(row.get('last_price'), at, 'exchange')

    def on_book(self, row, codes):
        code = row.get('code')
        if code not in codes:
            return
        with self.lock:
            for side in ('bid', 'ask'):
                book = row.get(side.title(), [])
                at = futu_time(row.get('svr_recv_time_' + side), code)
                # Gateway receive time is not an exchange timestamp. Closed-market
                # valuation deliberately ignores these cached book prices.
                self.quotes[codes[code]][side] = point(book[0][0], at, 'received') if book else None
