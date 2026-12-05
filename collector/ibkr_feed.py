"""IBKR market-data-only client. Never requests orders, positions, or account data."""
from datetime import datetime, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
import socket
import threading
import time
from common import Feed, point, utcnow


def contract_matches(i, c):
    return (str(c.conId) == i['conid'] and c.secType == 'OPT' and c.currency == 'USD'
            and c.lastTradeDateOrContractMonth[:8] == i['expiry'].replace('-', '')
            and c.right == i['putCall'] and Decimal(str(c.strike)) == Decimal(i['strike'])
            and Decimal(c.multiplier) == Decimal(i['multiplier'])
            and c.symbol == i['underlyingSymbol'])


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
                        owner.quotes[i['conid']][side] = point(price)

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
                if i and code in (200, 354, 10089, 10090, 10167, 10168, 10186, 10197):
                    with owner.lock:
                        owner.quotes[i['conid']]['error'] = f'IBKR 行情不可用（代码 {code}）；未申请付费行情'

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
                client.reqMarketDataType(2)  # Live where available, frozen when closed.
                for rid, i in client.ids.items():
                    c = Contract(); c.conId = int(i['conid']); c.exchange = 'SMART'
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
                    self.status(healthy, '已连接 · 仅请求现有 OPRA 权限')
                    self.stop.wait(8)
            except Exception as exc:
                self.status(False, 'IB Gateway 连接暂不可用：' + type(exc).__name__)
            finally:
                client.disconnect()
                self.status(False, 'IB Gateway 已断开，正在重连')
            self.stop.wait(10)
