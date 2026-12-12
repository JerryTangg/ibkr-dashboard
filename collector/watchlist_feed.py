"""Read regular-session snapshots for saved listings with existing OpenD rights."""
from collections import defaultdict
from decimal import Decimal, InvalidOperation
import socket
import fcntl
import hashlib
import re

from urllib.error import HTTPError

from common import futu_time, utcnow, runtime_directory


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


def snapshot_failure(value):
    """Classify provider failures without persisting its raw response.

    A provider's explicit seconds take priority. Otherwise the wait is an
    explicitly inferred conservative cooldown, not a claimed Futu SLA.
    """
    text = str(value).lower()
    if any(word in text for word in ('频率', '頻率', '频繁', '頻繁', '限频', '限流', '配额', '额度', '額度', 'quota', 'frequency', 'too many', 'rate limit')):
        wait = re.search(r'(?:retry\s+after|wait|等待)\s*[:：]?\s*(\d{1,4})\s*(?:seconds?|secs?|s\b|秒)', text)
        wait = wait or re.search(r'(\d{1,4})\s*秒(?:后|後)', text)
        seconds = min(3600, max(1, int(wait.group(1)))) if wait else 300 if any(word in text for word in ('quota', '配额', '额度', '額度')) else 60
        return 'unavailable', 'RATE_LIMITED', seconds, 'provider' if wait else 'conservative'
    if any(word in text for word in ('permission', '权限', '權限', 'entitlement')):
        return 'denied', 'NO_PERMISSION', None, None
    return 'unavailable', 'DISCONNECTED', None, None


def snapshot(stock, row, failure='unavailable', quality='unverified', phase='unknown', error_code=None):
    result = {'id': stock['id'], 'currency': stock['currency'], 'status': failure,
              'source': 'futu-opend', 'basis': 'regular-unadjusted', 'providerCode': provider_code(stock) or stock['venue'] + '.' + stock['code'],
              'timezone': 'Asia/Shanghai' if stock['market'] == 'CN' else 'Asia/Hong_Kong' if stock['market'] == 'HK' else 'America/New_York',
              'timeBasis': 'exchange', 'quality': quality, 'marketPhase': phase, 'priceKind': 'last', 'delaySeconds': None,
              **({'demandId': stock['demandId']} if stock.get('demandId') else {}),
              **({'errorCode': error_code} if error_code else {})}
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
    return dict(result, status='delayed' if quality == 'delayed' else 'snapshot', at=at, sourceAt=at, last=last, volumeUnit='shares',
                previous=quantity(row.get('prev_close_price'), positive=True),
                volume=volume, turnover=turnover)


def collect(site, stop):
    plan = site.request('watchlist')
    groups = defaultdict(list)
    for stock in plan['items']:
        groups[provider_code(stock).split('.')[0] if provider_code(stock) else 'unsupported'].append(stock)
    ctx = None
    offline = False
    rights, global_state = {}, {}
    cooldown, cooldown_basis = None, None
    try:
        for group, stocks in groups.items():
            for start in range(0, len(stocks), 100):
                if stop.is_set():
                    return
                batch = stocks[start:start + 100]
                data, failure = {}, 'unavailable'
                error_code, quality, phase = ('UNSUPPORTED' if group == 'unsupported' else 'DISCONNECTED'), 'unverified', 'unknown'
                permitted = group not in ('SH', 'SZ') or plan.get('usageConfirmed') is True
                if not permitted:
                    error_code = 'LICENSE_UNCONFIRMED'
                elif cooldown and group != 'unsupported':
                    error_code = 'RATE_LIMITED'
                if group != 'unsupported' and not offline and permitted and not cooldown:
                    try:
                        if not ctx:
                            with socket.create_connection(('127.0.0.1', 11111), timeout=3):
                                pass
                            from futu import OpenQuoteContext, UserInfoField
                            ctx = OpenQuoteContext(host='127.0.0.1', port=11111)
                            try:
                                ret, values = ctx.get_user_info(info_field=[UserInfoField.QOTRIGHT])
                                if ret == 0: rights = values
                                ret, values = ctx.get_global_state()
                                if ret == 0: global_state = values
                            except Exception:
                                pass  # Missing health/rights evidence stays unverified.
                        market_key = 'hk' if group == 'HK' else 'us' if group == 'US' else 'cn'
                        if global_state.get('qot_logined') and rights.get(market_key + '_qot_right') in ('LV1', 'LV2', 'LV3'):
                            quality = 'realtime'
                        state = global_state.get('market_' + ('sh' if group == 'SH' else 'sz' if group == 'SZ' else market_key))
                        phase = 'trading' if state in ('MORNING', 'AFTERNOON') else 'lunch' if state == 'REST' else 'closed' if state in ('CLOSED', 'NONE', 'PRE_MARKET_BEGIN', 'PRE_MARKET_END', 'AFTER_HOURS_BEGIN', 'AFTER_HOURS_END', 'NIGHT_OPEN', 'NIGHT_END') else 'unknown'
                        ret, rows = ctx.get_market_snapshot([provider_code(i) for i in batch])
                        error_code = None if ret == 0 else 'DISCONNECTED'
                        if ret == 0:
                            data = {row['code']: row for row in rows.to_dict('records')}
                        else:
                            failure, error_code, cooldown, cooldown_basis = snapshot_failure(rows)
                    except (ConnectionError, OSError):
                        offline, error_code = True, 'DISCONNECTED'
                quotes = [snapshot(i, data.get(provider_code(i)), failure, quality, phase, error_code) for i in batch]
                if error_code == 'RATE_LIMITED':
                    for quote in quotes:
                        quote.update(retryAfterSeconds=cooldown, retryAfterBasis=cooldown_basis, retryAfterScope='source')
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
        except HTTPError as error:
            if error.code in (401, 403):
                stop.set()
                print('watchlist authorization requires owner action', flush=True)
            else:
                print('watchlist snapshot retry: HTTPError', flush=True)
        except Exception as error:
            print('watchlist snapshot retry: ' + type(error).__name__, flush=True)
        return
    # A local preview and an existing hosted collector may share one OpenD.
    # Only one process polls each destination for the lifetime of its polling loop.
    runtime = runtime_directory()
    target = hashlib.sha256((site.url + ':' + (getattr(site, 'collector_host', None) or 'legacy')).encode()).hexdigest()[:16]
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
        except HTTPError as error:
            if error.code in (401, 403):
                stop.set()
                print('watchlist authorization requires owner action', flush=True)
                return
            print('watchlist snapshot retry: HTTPError', flush=True)
        except Exception as error:
            print('watchlist snapshot retry: ' + type(error).__name__, flush=True)
        if stop.wait(60):
            return
