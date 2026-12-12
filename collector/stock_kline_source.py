"""Pinned OpenD K-line adapter. Decode optional protobuf fields before pandas.

No account or trading APIs. A failed identity, calendar or basis check remains
unavailable; snapshots never synthesize OHLC or a missing volume.
"""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
import hashlib
import json
import math

from common import utcnow, futu_time

TYPES = {'1m': ('K_1M', 1), '5m': ('K_5M', 6), '15m': ('K_15M', 7),
         '60m': ('K_60M', 9), 'day': ('K_DAY', 2), 'week': ('K_WEEK', 3), 'month': ('K_MON', 4)}

class SourceRateLimit(RuntimeError):
    pass


def source_failure(message):
    text = str(message).lower()
    if any(w in text for w in ('频率','频繁','额度','quota','frequency','too many')):
        raise SourceRateLimit('Provider request or subscription quota reached')
    if any(w in text for w in ('权限','權限','permission','entitlement')):
        raise PermissionError('Provider quote permission unavailable')
    raise RuntimeError('OpenD source request failed')


def optional_decimal(value):
    if value is None:
        return None
    try:
        n = Decimal(str(value))
        return n if n.is_finite() else None
    except Exception:
        return None


def number(value, integer=False, zero=False, signed=False):
    if value is None or isinstance(value, bool):
        raise ValueError('Missing numeric source field')
    n = Decimal(str(value))
    if not n.is_finite() or (not signed and n < 0) or (not zero and not n) or abs(n) >= Decimal('1e18') or (integer and n != n.to_integral_value()):
        raise ValueError('Invalid source price or shares')
    return str(int(n)) if integer else format(n, 'f')


def raw_response(response, kind, code, interval, rehab=1):
    """Each row gets a new dictionary and explicit field presence.

    `hpVolume` is a high precision share count, NOT a lot count. Only integral
    shares are accepted for this product. CurKL has no rehab response field;
    its matching request and an overlapping history check provide the proof.
    """
    if response.retType != 0 or not response.HasField('s2c'):
        raise RuntimeError('OpenD K-line request rejected')
    data = response.s2c
    prefix = {1: 'HK', 11: 'US'}.get(data.security.market)
    if not prefix or prefix + '.' + data.security.code != code:
        raise ValueError('Source security mismatch')
    if kind == 'push' and (data.rehabType != rehab or data.klType != TYPES[interval][1]):
        raise ValueError('Source K-line adjustment or interval mismatch')
    rows = []
    for pb in data.klList:
        raw = {'time': pb.time, 'blank': pb.isBlank, 'fields': {}, 'raw': {}, 'invalidFields': [], 'receivedAt': utcnow()}
        for field, target in (('openPrice', 'open'), ('highPrice', 'high'), ('lowPrice', 'low'), ('closePrice', 'close')):
            raw['fields'][field] = pb.HasField(field)
            raw['raw'][field] = str(getattr(pb, field)) if pb.HasField(field) else None
            try:
                raw[target] = number(getattr(pb, field),zero=True,signed=True) if pb.HasField(field) and not pb.isBlank else None
            except ValueError:
                raw[target] = None; raw['invalidFields'].append(field)
        volume_field = 'hpVolume' if pb.HasField('hpVolume') else 'volume'
        raw['fields']['volume'] = pb.HasField('volume')
        raw['fields']['hpVolume'] = pb.HasField('hpVolume')
        raw['raw'][volume_field] = str(getattr(pb, volume_field)) if pb.HasField(volume_field) else None
        try:
            raw['volumeShares'] = number(getattr(pb, volume_field), integer=True, zero=True) if pb.HasField(volume_field) and not pb.isBlank else None
        except ValueError:
            raw['volumeShares'] = None; raw['invalidFields'].append(volume_field)
        # Presence is retained even for an invalid row. Normalization quarantines
        # it, so the next row cannot inherit the previous row's price/volume.
        rows.append(raw)
    return {'rows': rows, 'next': bytes(data.nextReqKey) if kind == 'history' and data.HasField('nextReqKey') else None}


def query(ctx, kind, code, interval, start=None, end=None, page=None, autype='qfq', num=1000):
    from futu.quote.quote_query import CurKlineQuery, RequestHistoryKlineQuery
    from futu import Session, KL_FIELD
    from futu.common.utils import normalize_start_end_date
    query_type = RequestHistoryKlineQuery if kind == 'history' else CurKlineQuery

    def decode(pb):
        if pb.retType != 0:
            return -1, pb.retMsg, None
        return 0, '', raw_response(pb, kind, code, interval, 1 if autype == 'qfq' else 0)
    processor = ctx._get_sync_query_processor(query_type.pack_req, decode)
    args = {'code': code, 'ktype': TYPES[interval][0], 'autype': autype, 'conn_id': ctx.get_sync_conn_id(),
            'security_firm': ctx._OpenQuoteContext__security_firm}
    if kind == 'history':
        ret, message, start, end = normalize_start_end_date(start, end, 365)
        if ret != 0:
            raise ValueError('Invalid native history bounds')
        args.update(start_date=start, end_date=end, fields=KL_FIELD.ALL_REAL, max_num=1000,
                    next_req_key=page, extended_time=False, session=Session.RTH)
    else:
        args['num'] = num
    ret, message, result = processor(**args)
    if ret != 0:
        source_failure(message)
    return result


def identity(stock, row, actions):
    code = ('HK.' if stock['market'] == 'HK' else 'US.') + stock['code']
    exchange = {'US_NASDAQ': 'NASDAQ', 'US_NYSE': 'NYSE', 'US_AMEX': 'AMEX',
                'HK_MAINBOARD': 'HK', 'HK_GEMBOARD': 'HK', 'HK_HKEX': 'HK'}.get(row.get('exchange_type'))
    # Explicit USD/HKD ordinary-share mappings are confined to the verified
    # exchange and provider security ID. HK RMB counters and funds are rejected.
    valid_currency = stock['currency'] == ('HKD' if exchange == 'HK' else 'USD')
    if row.get('code') != code or row.get('stock_type') != 'STOCK' or exchange != stock['venue'] or not valid_currency or row.get('delisting') is True:
        raise ValueError('Ordinary share identity or currency not verified')
    stock_id = str(row.get('stock_id', ''))
    if not stock_id.isdigit():
        raise ValueError('Provider security ID missing')
    canonical = [{k: str(v) for k, v in sorted(r.items())} for r in actions]
    fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'provider': 'futu', 'providerCode': code, 'providerSecurityId': stock_id, 'exchange': exchange,
            'securityType': 'STOCK', 'currency': stock['currency'], 'timeZone': 'Asia/Hong_Kong' if stock['market'] == 'HK' else 'America/New_York',
            'session': 'RTH', 'adjustment': 'qfq', 'timeSemantics': 'start', 'timeRule': 'futu-rth-end-v2', 'factorFingerprint': fingerprint,
            'evidence': {'history': False, 'current': False, 'push': False, 'cashDividend': False, 'split': False,
                         'source': 'futu-api 10.11.7108; native protocol; corporate-action comparisons pending'}}


def infer_semantics(rows, interval, calendar):
    """Pinned futu-api 10.11.7108 RTH rule verified for HK/US native bars.

    Opening/final samples cannot override this rule during a partial session.
    Contradictory or unlocatable labels are isolated by normalize_time().
    """
    return 'end' if interval.endswith('m') else 'start'


class OpeningAuction(ValueError):
    """A separate opening print has no regular-session OHLCV interval."""


def normalize_time(raw, interval, source, calendar, semantics='start'):
    local = datetime.fromisoformat(raw['time']).replace(tzinfo=ZoneInfo(source['timeZone']))
    date = local.date().isoformat()
    trade = next((d for d in calendar if d['time'] == date), None)
    if interval.endswith('m') or interval == 'day':
        if not trade or trade['trade_date_type'] not in ('WHOLE', 'MORNING', 'AFTERNOON'):
            raise ValueError('Trading calendar is unavailable for bar')
    hk = source['timeZone'] == 'Asia/Hong_Kong'
    if interval.endswith('m'):
        step = int(interval[:-1])
        # Native 60m end labels include short bars before HK lunch and market
        # close. Anchor to each verified session, rather than subtracting 60m
        # from 12:00 and overlapping the previous bar.
        if semantics == 'end':
            end_minute = local.hour*60+local.minute
            anchor = 780 if hk and end_minute > 780 else 570
            index = max(0, math.ceil((end_minute-anchor)/step)-1)
            start = local.replace(hour=anchor//60,minute=anchor%60,second=0)+timedelta(minutes=index*step)
        else:
            start = local
        minute = start.hour * 60 + start.minute
        # The source calendar determines half sessions; no weekend/holiday guess.
        close = 720 if trade['trade_date_type'] == 'MORNING' and hk else 780 if trade['trade_date_type'] == 'MORNING' else 970 if hk else 960
        if minute < 570 or minute >= close or (hk and 720 <= minute < 780) or (trade['trade_date_type'] == 'AFTERNOON' and minute < 780):
            raise ValueError('Extended-session bar rejected')
        boundary = min(close, 720 if hk and minute < 720 else close)
        end = min(local if semantics == 'end' else start + timedelta(minutes=step), start.replace(hour=boundary//60, minute=boundary%60, second=0))
        if end <= start:
            raise OpeningAuction('Opening auction point has no regular-session interval')
        regular_close=720 if trade['trade_date_type']=='MORNING' else 960
        if hk and end.hour*60+end.minute==regular_close:
            end += timedelta(minutes=10)  # CAS revisions belong to the native final bar.
    else:
        start = local.replace(hour=0, minute=0, second=0)
        if interval == 'day':
            close = 730 if trade['trade_date_type'] == 'MORNING' and hk else 780 if trade['trade_date_type'] == 'MORNING' else 970 if hk else 960
            end = start.replace(hour=close//60, minute=close%60)
        elif interval == 'week':
            boundary = start + timedelta(days=7-start.weekday())
        else:
            boundary = start.replace(year=start.year+1, month=1, day=1) if start.month == 12 else start.replace(month=start.month+1, day=1)
        if interval in ('week','month'):
            days=[d for d in calendar if start.date().isoformat()<=d['time']<boundary.date().isoformat()]
            if not days:raise ValueError('Period exchange calendar unavailable')
            last=max(days,key=lambda d:d['time']);half=last['trade_date_type']=='MORNING'
            close=730 if hk and half else 970 if hk else 780 if half else 960
            end=datetime.fromisoformat(last['time']).replace(tzinfo=ZoneInfo(source['timeZone']))+timedelta(minutes=close)
            if max(d['time'] for d in calendar)<boundary.date().isoformat() and datetime.fromisoformat(raw['receivedAt'].replace('Z','+00:00'))<boundary:
                end=boundary  # Future trading calendar not supplied: do not declare a close early.
    iso = lambda d: d.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    return {'barKey': iso(start), 'tradingDate': start.date().isoformat(), 'periodStart': iso(start), 'periodEnd': iso(end), 'sourceTimeKey': raw['time']}


def normalize(raw, interval, source, calendar, semantics='start', historical=False):
    timing = normalize_time(raw, interval, source, calendar, semantics)
    if raw['blank'] or any(raw.get(k) is None for k in ('open', 'high', 'low', 'close', 'volumeShares')):
        raise ValueError('Blank or incomplete native bar')
    if Decimal(raw['high']) < max(Decimal(raw['open']), Decimal(raw['close'])) or Decimal(raw['low']) > min(Decimal(raw['open']), Decimal(raw['close'])) or Decimal(raw['high']) < Decimal(raw['low']):
        raise ValueError('Invalid native OHLC')
    ended = datetime.fromisoformat(timing['periodEnd'].replace('Z', '+00:00')) <= datetime.fromisoformat(raw['receivedAt'].replace('Z', '+00:00'))
    return {**timing, **{k: raw[k] for k in ('open', 'high', 'low', 'close', 'volumeShares', 'receivedAt')},
            'state': 'confirmed' if historical and ended else 'ended' if ended else 'forming'}


def normalized_gap(raw, interval, source, calendar, semantics):
    timing = normalize_time(raw, interval, source, calendar, semantics)
    return {'from': timing['periodStart'], 'to': timing['periodEnd'], 'kind': 'unknown', 'reason': '原生空柱或字段无效，等待同源核对', 'slot': True}


def compare_overlap(history, current):
    by_time = {b['time']: b for b in history if not b['blank']}
    compared = 0
    for bar in current[:-1]:
        other = by_time.get(bar['time'])
        if not other or bar['blank']:
            continue
        fields = ('open', 'high', 'low', 'close', 'volumeShares')
        # Any comparable field conflict wins over incomplete evidence elsewhere.
        if any(bar.get(k) is not None and other.get(k) is not None and Decimal(bar[k]) != Decimal(other[k]) for k in fields):
            return 'conflict'
        if all(bar.get(k) is not None and other.get(k) is not None for k in fields):
            compared += 1
    return 'matched' if compared >= 2 else 'insufficient'


def comparable(history, current):
    return compare_overlap(history, current) == 'matched'


def merge_live_identity(previous, incoming, comparison='insufficient'):
    result = json.loads(json.dumps(incoming))
    same = previous and {k:v for k,v in previous.items() if k != 'evidence'} == {k:v for k,v in incoming.items() if k != 'evidence'}
    if same and comparison != 'conflict':
        for key in ('history', 'current', 'push', 'cashDividend', 'split'):
            result['evidence'][key] = bool(previous['evidence'].get(key) or result['evidence'].get(key))
    if comparison == 'conflict':
        result['evidence']['current'] = False
    return result


def expected_slots(calendar, interval, zone):
    if not interval.endswith('m'):
        return []
    step, hk = int(interval[:-1]), zone == 'Asia/Hong_Kong'
    result = []
    for trade in calendar:
        date = datetime.fromisoformat(trade['time']).replace(tzinfo=ZoneInfo(zone))
        half = trade['trade_date_type'] == 'MORNING'
        sessions = [(570,720)] + ([] if half else [(780,960)]) if hk else [(570,780 if half else 960)]
        if trade['trade_date_type'] == 'AFTERNOON':
            sessions = [(780,960)]
        for start,end in sessions:
            for minute in range(start,end,step):
                dt=date+timedelta(minutes=minute)
                result.append(dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z'))
    return sorted(result)


def adjustment_checks(actions, prices):
    """Independent Decimal application of every subsequent native QFQ factor.

    `prices` contains raw and qfq daily records around cash/split events. Missing
    samples cannot enable a live basis. Price tolerance reflects source doubles.
    """
    found = {'cashDividend': False, 'split': False}
    for sample in prices:
        date, raw, adjusted = sample['date'], Decimal(sample['raw']), Decimal(sample['adjusted'])
        later = sorted((a for a in actions if str(a['ex_div_date'])[:10] > date), key=lambda a: str(a['ex_div_date']))
        expected = raw
        for action in later:
            a, b = action.get('forward_adj_factorA'), action.get('forward_adj_factorB')
            if a is None or b is None or not math.isfinite(float(a)) or not math.isfinite(float(b)):
                raise ValueError('Missing native forward adjustment factors')
            expected = expected * Decimal(str(a)) + Decimal(str(b))
        if abs(expected-adjusted) > max(Decimal('0.000001'), abs(adjusted)*Decimal('0.00000001')):
            raise ValueError('QFQ action sample differs from native factors')
        found['cashDividend'] |= any(optional_decimal(a.get('per_cash_div')) is not None and optional_decimal(a.get('per_cash_div')) > 0 for a in later)
        found['split'] |= any(optional_decimal(a.get('split_ratio')) is not None and optional_decimal(a.get('split_ratio')) not in (0, 1) for a in later)
    return found
