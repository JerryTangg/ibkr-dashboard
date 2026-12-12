"""Small, broker-independent quote contract; never stores credentials or positions."""
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo
import copy
import threading


def utcnow():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def point(price, at=None, basis='received'):
    try:
        p = Decimal(str(price))
        if not p.is_finite() or p <= 0 or p >= Decimal('1e15'):
            return None
        return {'price': format(p, 'f'), 'at': at or utcnow(), 'timeBasis': basis}
    except (InvalidOperation, ValueError, TypeError):
        return None


def futu_time(value, code):
    try:
        dt = datetime.fromisoformat(str(value))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=ZoneInfo('Asia/Shanghai' if code.startswith(('SH.', 'SZ.')) else 'Asia/Hong_Kong' if code.startswith('HK.') else 'America/New_York'))
        return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    except (ValueError, TypeError):
        return None


def empty_quote(instrument):
    return {'conid': instrument['conid'], 'provider': instrument['provider'], 'sourceCode': '',
            'mode': 'unknown', 'market': 'unknown', 'last': None, 'bid': None, 'ask': None,
            'error': '等待合约验证和报价'}


class Feed:
    def __init__(self, instruments, stop):
        self.instruments = instruments
        self.stop = stop
        self.lock = threading.RLock()
        self.quotes = {i['conid']: empty_quote(i) for i in instruments}
        self.connected = False
        self.message = '正在连接本机网关'
        self.checked = 0.0
        self.thread = None

    def start(self):
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def snapshot(self):
        import time
        with self.lock:
            healthy = self.connected and time.monotonic() - self.checked < 40
            return {'connected': healthy, 'message': self.message if healthy else '本机网关未连接或心跳超时'}, copy.deepcopy(list(self.quotes.values()))

    def status(self, connected, message):
        import time
        with self.lock:
            self.connected, self.message, self.checked = connected, message[:300], time.monotonic()

    def reset(self):
        with self.lock:
            self.quotes = {i['conid']: empty_quote(i) for i in self.instruments}


def runtime_directory():
    """Owner-only local process state; system services use their StateDirectory."""
    import os
    from pathlib import Path
    configured = os.environ.get('FOMO_COLLECTOR_RUNTIME')
    runtime = Path(configured) if configured else Path(__file__).resolve().parents[1] / 'private'
    runtime.mkdir(mode=0o700, parents=True, exist_ok=True)
    return runtime
