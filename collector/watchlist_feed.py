"""Read regular-session snapshots for saved listings with existing OpenD rights."""
from collections import defaultdict
from decimal import Decimal, InvalidOperation
import socket
import fcntl
import hashlib
from pathlib import Path

from common import futu_time, utcnow


def quantity(value, positive=False, integer=False):
    try:
        n = Decimal(str(value))
        if not n.is_finite() or n < 0 or (positive and not n) or (integer and n != n.to_integral_value()):
            return None
        return format(n, 'f')
    except (InvalidOperation, ValueError, TypeError):
        return None


def provider_code(stock):
    prefix = 'US' if stock['market'] == 'US' else stock['venue']
    return prefix + '.' + stock['code'] if prefix in ('US', 'HK', 'SH', 'SZ') else None


def snapshot(stock, row, failure='unavailable'):
    result = {'id': stock['id'], 'currency': stock['currency'], 'status': failure}
    if not row or row.get('code') != provider_code(stock):
        return result
    at = futu_time(row.get('update_time'), row['code'])
    last = quantity(row.get('last_price'), positive=True)
    if not at or not last or row.get('currency') not in (None, '', 'N/A', stock['currency']):
        return result
    volume = quantity(row.get('volume'), integer=True)
    turnover = quantity(row.get('turnover'))
    # Some sources send a zero placeholder for missing turnover despite trades.
    if turnover is not None and not Decimal(turnover) and volume and Decimal(volume) > 0:
        turnover = None
    return dict(result, status='snapshot', at=at, last=last,
                previous=quantity(row.get('prev_close_price'), positive=True),
                volume=volume, turnover=turnover)


def collect(site, stop):
    plan = site.request('watchlist')
    groups = defaultdict(list)
    for stock in plan['items']:
        groups[provider_code(stock).split('.')[0] if provider_code(stock) else 'unsupported'].append(stock)
    ctx = None
    offline = False
    try:
        for group, stocks in groups.items():
            for start in range(0, len(stocks), 100):
                if stop.is_set():
                    return
                batch = stocks[start:start + 100]
                data, failure = {}, 'unavailable'
                if group != 'unsupported' and not offline:
                    try:
                        if not ctx:
                            with socket.create_connection(('127.0.0.1', 11111), timeout=3):
                                pass
                            from futu import OpenQuoteContext
                            ctx = OpenQuoteContext(host='127.0.0.1', port=11111)
                        ret, rows = ctx.get_market_snapshot([provider_code(i) for i in batch])
                        if ret == 0:
                            data = {row['code']: row for row in rows.to_dict('records')}
                        elif any(word in str(rows).lower() for word in ('permission', '权限', '權限', 'entitlement')):
                            failure = 'denied'
                    except (ConnectionError, OSError):
                        offline = True
                quotes = [snapshot(i, data.get(provider_code(i)), failure) for i in batch]
                site.request('watchlist', {'revision': plan['revision'], 'collectedAt': utcnow(), 'quotes': quotes})
                if ctx and stop.wait(3):
                    return
    finally:
        if ctx:
            ctx.close()


def watchlist_loop(site, stop, once=False):
    if once:
        try:
            collect(site, stop)
        except Exception as error:
            print('watchlist snapshot retry: ' + type(error).__name__, flush=True)
        return
    # A local preview and an existing hosted collector may share one OpenD.
    # Only one process polls each destination for the lifetime of its polling loop.
    runtime = Path(__file__).resolve().parents[1] / 'private'
    runtime.mkdir(mode=0o700, exist_ok=True)
    target = hashlib.sha256(site.url.encode()).hexdigest()[:16]
    with (runtime / ('watchlist-' + target + '.lock')).open('a') as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        poll(site, stop)


def poll(site, stop):
    while not stop.is_set():
        try:
            collect(site, stop)
        except Exception as error:
            print('watchlist snapshot retry: ' + type(error).__name__, flush=True)
        if stop.wait(60):
            return
