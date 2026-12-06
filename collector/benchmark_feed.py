"""Read-only SPY/QQQ regular-session history and corporate actions from OpenD.

No adjusted-price shortcut, trading API, subscription purchase, or account data.
The backend validates and computes total returns from these source records.
"""
from datetime import datetime, timedelta
from decimal import Decimal
import json
import math
import socket
from zoneinfo import ZoneInfo
from common import utcnow


def completed_end(requested, now=None):
    now = now or datetime.now(ZoneInfo('America/New_York'))
    # Conservatively wait until the next NY calendar day, including half days.
    previous = now.astimezone(ZoneInfo('America/New_York')).date() - timedelta(days=1)
    return min(datetime.strptime(requested, '%Y%m%d').date(), previous).strftime('%Y%m%d')


def source_number(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    number = Decimal(str(value))
    if not number.is_finite():
        raise ValueError('Non-finite source number')
    return format(number, 'f')


def collect_benchmarks(plan):
    from futu import OpenQuoteContext, SysConfig, RET_OK, KLType, AuType, TradeDateMarket
    if plan.get('version') != 1 or plan.get('symbols') != ['SPY', 'QQQ']:
        raise ValueError('Unsupported benchmark plan')
    SysConfig.enable_console_log(False)
    SysConfig.set_all_thread_daemon(True)
    start, end = plan['start'], completed_end(plan['end'])
    start_iso = datetime.strptime(start, '%Y%m%d').strftime('%Y-%m-%d')
    end_iso = datetime.strptime(end, '%Y%m%d').strftime('%Y-%m-%d')
    if start >= end:
        raise ValueError('No completed benchmark interval')
    with socket.create_connection(('127.0.0.1', 11111), timeout=3):
        pass
    ctx = OpenQuoteContext(host='127.0.0.1', port=11111)
    try:
        ret, calendar = ctx.request_trading_days(market=TradeDateMarket.US, start=start_iso, end=end_iso)
        if ret != RET_OK or any(row['trade_date_type'] not in ('WHOLE', 'MORNING', 'AFTERNOON') for row in calendar):
            raise RuntimeError('Trading calendar unavailable')
        batch = {'version': 1, 'source': 'futu-opend', 'currency': 'USD', 'priceType': 'unadjusted-close',
                 'collectedAt': utcnow(), 'calendar': {'start': start, 'end': end,
                 'sessions': [row['time'].replace('-', '') for row in calendar]}, 'series': []}
        for symbol in ('SPY', 'QQQ'):
            series = {'symbol': symbol, 'prices': [], 'actions': []}
            try:
                key, pages = None, 0
                while True:
                    ret, rows, key = ctx.request_history_kline('US.' + symbol, start=start_iso, end=end_iso,
                        ktype=KLType.K_DAY, autype=AuType.NONE, max_count=1000, page_req_key=key, extended_time=False)
                    if ret != RET_OK:
                        raise RuntimeError('Daily history unavailable')
                    series['prices'].extend({'date': row['time_key'][:10].replace('-', ''), 'close': source_number(row['close'])}
                                            for row in rows.to_dict('records'))
                    pages += 1
                    if key is None:
                        break
                    if pages >= 4:
                        raise RuntimeError('History exceeds supported calendar window')
                ret, actions = ctx.get_rehab('US.' + symbol)
                if ret != RET_OK:
                    raise RuntimeError('Corporate actions unavailable')
                series['actions'] = [{key: str(value) if key == 'ex_div_date' else source_number(value)
                                      for key, value in row.items()} for row in actions.to_dict('records')]
            except Exception:
                # Retain any source records, but never publish a partial series.
                series['issue'] = 'SOURCE_UNAVAILABLE'
            batch['series'].append(series)
        return batch
    finally:
        ctx.close()


def sync_benchmarks(site):
    plan = site.request('benchmarks')
    if not plan or not plan['needsUpdate']:
        return None
    return site.request('benchmarks', collect_benchmarks(plan))


def benchmark_loop(site, stop):
    while not stop.is_set():
        try:
            result = sync_benchmarks(site)
            if result:
                print(json.dumps({'event': 'benchmarks', 'accepted': result['accepted'], 'series': result['series']}, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({'event': 'benchmark_retry', 'error_type': type(exc).__name__}), flush=True)
        stop.wait(300)


if __name__ == '__main__':
    import getpass
    import logging
    import sys
    from market_collector import Site
    logging.disable(logging.CRITICAL)
    raw = getpass.getpass('Hidden configuration: ') if sys.stdin.isatty() else sys.stdin.readline()
    site = Site(json.loads(raw))
    del raw
    result = sync_benchmarks(site)
    print(json.dumps({'event': 'benchmarks', 'result': result}, ensure_ascii=False), flush=True)
