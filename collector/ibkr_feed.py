"""IBKR market-data-only client. Never requests orders, positions, or account data."""
from datetime import datetime, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
import socket
import threading
import time
from common import Feed, point, utcnow


def contract_matches(i, c):
    if str(c.conId) != i['conid'] or c.secType != i['assetCategory'] or c.currency != i['currency']:
        return False
    def same_symbol(left, right):
        left, right = str(left).upper(), str(right).upper()
        return left == right or (left.isdigit() and right.isdigit() and int(left) == int(right))
    if i['assetCategory'] == 'STK':
        return same_symbol(c.symbol, i['symbol'])
    if i['assetCategory'] != 'OPT':
        return False
    try:
        return (c.lastTradeDateOrContractMonth[:8] == i['expiry'].replace('-', '')
                and str(c.right).upper()[:1] == i['putCall']
                and Decimal(str(c.strike)) == Decimal(i['strike'])
                and Decimal(str(c.multiplier)) == Decimal(i['multiplier'])
                and same_symbol(c.symbol, i['underlyingSymbol']))
    except (ValueError, TypeError, ArithmeticError):
        return False


def quote_error(code):
    # IBKR can report missing live entitlement while continuing to send the
    # requested delayed stream. A delayed tick is still labelled as delayed.
    if code in (10167, 10090):
        return None
    if code == 200:
        return 'IBKR 无法确认此合约（代码 200）'
    if code in (354, 10089, 10168, 10186, 10197):
        return f'IBKR 行情不可用（代码 {code}）'
    return None


FALLBACK_CODES = (354, 10089, 10168, 10186)


def session_state(details, now=None):
    """Use broker-published liquid hours, including holiday closure, not weekdays."""
    try:
        zone = ZoneInfo({'US/Eastern': 'America/New_York'}.get(details.timeZoneId, details.timeZoneId))
        now = now or datetime.now(timezone.utc)
        local = now.astimezone(zone)
        today = local.strftime('%Y%m%d')
        entries = [e for e in details.liquidHours.split(';') if e.startswith(today + ':')]
        if not entries:
            return 'unknown'
        for entry in entries:
            if entry.endswith(':CLOSED'):
                continue
            for span in entry.split(','):
                start, end = span.split('-')
                if ':' not in start:
                    start = today + ':' + start
                if ':' not in end:
                    end = today + ':' + end
                a = datetime.strptime(start, '%Y%m%d:%H%M').replace(tzinfo=zone)
                b = datetime.strptime(end, '%Y%m%d:%H%M').replace(tzinfo=zone)
                if a <= local < b:
                    return 'open'
        return 'closed'
    except (ValueError, KeyError, AttributeError):
        return 'unknown'


class IBKRFeed(Feed):
    def __init__(self, instruments, stop, port=4001):
        super().__init__(instruments, stop)
        self.port = port

    def run(self):
        from ibapi.client import EClient
        from ibapi.wrapper import EWrapper
        from ibapi.contract import Contract
        owner = self

        class Client(EWrapper, EClient):
            def __init__(self):
                EClient.__init__(self, self)
                self.ready = threading.Event()
                self.ids = {n + 100: i for n, i in enumerate(owner.instruments)}
                self.details = {}
                self.matches = {}
                self.last_heartbeat = 0.0
                self.data_available = True

            def nextValidId(self, orderId):
                self.ready.set()

            def currentTime(self, server_time):
                self.last_heartbeat = time.monotonic()

            def connectionClosed(self):
                owner.status(False, 'IB Gateway 连接已断开')

            def contractDetails(self, reqId, details):
                self.matches.setdefault(reqId, []).append(details)

            def contractDetailsEnd(self, reqId):
                i = self.ids.get(reqId)
                if not i:
                    return
                found = self.matches.pop(reqId, [])
                with owner.lock:
                    q = owner.quotes[i['conid']]
                    if len(found) != 1 or not contract_matches(i, found[0].contract):
                        q['error'] = 'IBKR 合约信息与账本不一致'; return
                    d = found[0]
                    self.details[reqId] = d
                    q.update(sourceCode=d.contract.localSymbol, market=session_state(d), error=None)
                # Streaming existing subscriptions. Never a regulatory/paid snapshot.
                self.reqMktData(reqId, d.contract, '', False, False, [])

            def marketDataType(self, reqId, marketDataType):
                i = self.ids.get(reqId)
                if i:
                    with owner.lock:
                        q = owner.quotes[i['conid']]
                        q['mode'] = {1: 'realtime', 2: 'frozen', 3: 'delayed', 4: 'delayed_frozen'}.get(marketDataType, 'unknown')
                        if marketDataType in (2, 4):
                            q['market'] = 'closed'

            def tickPrice(self, reqId, tickType, price, attrib):
                i = self.ids.get(reqId)
                side = {1: 'bid', 2: 'ask', 4: 'last', 66: 'bid', 67: 'ask', 68: 'last'}.get(tickType)
                if i and side:
                    with owner.lock:
                        q = owner.quotes[i['conid']]
                        value = point(price)
                        q[side] = value
                        if value and q['error'] in (quote_error(code) for code in FALLBACK_CODES):
                            q['error'] = None

            def tickString(self, reqId, tickType, value):
                i = self.ids.get(reqId)
                if i and tickType in (45, 88):
                    try:
                        at = datetime.fromtimestamp(int(value), timezone.utc).isoformat().replace('+00:00', 'Z')
                        with owner.lock:
                            p = owner.quotes[i['conid']]['last']
                            if p:
                                p.update(at=at, timeBasis='exchange')
                    except (ValueError, OverflowError):
                        pass

            def error(self, reqId, *args):
                # SDK 10.51 adds errorTime before errorCode; tolerate older releases.
                if len(args) >= 4:
                    _, code, message, *_ = args
                else:
                    code, message, *_ = args
                if code == 1100:
                    self.data_available = False
                if code in (1101, 1102):
                    self.data_available = True
                i = self.ids.get(reqId)
                error = quote_error(code)
                if i and error:
                    with owner.lock:
                        q = owner.quotes[i['conid']]
                        if code not in FALLBACK_CODES or not any(q[side] for side in ('bid', 'ask', 'last')):
                            q['error'] = error

        while not self.stop.is_set():
            client = Client()
            try:
                with socket.create_connection(('127.0.0.1', self.port), timeout=3):
                    pass
                self.reset()
                client.connect('127.0.0.1', self.port, clientId=71)
                threading.Thread(target=client.run, daemon=True).start()
                if not client.ready.wait(12):
                    raise TimeoutError('IB handshake')
                # Live where entitled; otherwise use IBKR's delayed/frozen feed.
                client.reqMarketDataType(4)
                for rid, i in client.ids.items():
                    c = Contract(); c.conId = int(i['conid'])
                    client.reqContractDetails(rid, c)
                while not self.stop.is_set() and client.isConnected():
                    client.reqCurrentTime()
                    self.stop.wait(2)
                    healthy = client.data_available and time.monotonic() - client.last_heartbeat < 30
                    with self.lock:
                        for rid, d in client.details.items():
                            q = self.quotes[client.ids[rid]['conid']]
                            if q['mode'] not in ('frozen', 'delayed_frozen'):
                                q['market'] = session_state(d)
                    self.status(healthy, '已连接 · 只读行情，按实际权限标注延迟')
                    self.stop.wait(8)
            except Exception as exc:
                self.status(False, 'IB Gateway 连接暂不可用：' + type(exc).__name__)
            finally:
                client.disconnect()
                self.status(False, 'IB Gateway 已断开，正在重连')
            self.stop.wait(10)
