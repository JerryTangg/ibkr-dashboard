"""On-demand native stock K lines, independent of holdings and watch snapshots."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from decimal import Decimal
from queue import Queue, Empty, Full
from threading import RLock, Thread
from urllib.error import HTTPError
from zoneinfo import ZoneInfo
import copy
import json
import socket
import time
import uuid

from common import utcnow, futu_time
from stock_kline_source import TYPES, OpeningAuction, SourceRateLimit, compare_overlap, merge_live_identity, expected_slots, identity, infer_semantics, normalize, normalized_gap, number, optional_decimal, query, raw_response, source_failure


def status(connection='waiting', reason='等待行情来源', history=False, live=False, phase='unknown', permission='unknown'):
    return {'connection': connection, 'permission': permission, 'delaySeconds': None, 'marketPhase': phase,
            'reason': reason, 'historyAvailable': history, 'liveAvailable': live}


class Coalescer:
    """Full cumulative bars replace one another, never sum their volume."""
    def __init__(self, limit=4096):
        self.queue = Queue(limit)
        self.overflow = False
        self.received = 0
        self.forwarded = 0

    def put(self, event):
        self.received += 1
        try:
            self.queue.put_nowait(event)
        except Full:
            self.overflow = True


class HistoryLeaseRestart(RuntimeError):
    pass


class OpenDSource:
    def __init__(self, events):
        self.events, self.ctx = events, None
        self.lock = RLock()
        self.items, self.owned, self.metadata = {}, {}, {}
        self.calendar_cache = {}
        self.connection_generation = 0
        self.online = False
        self.rights, self.global_state = {}, {}
        self.rights_checked = 0

    def connect(self):
        if self.ctx:
            if self.online:return
            self.close()
        import futu
        from futu import OpenQuoteContext, SysConfig, CurKlineHandlerBase, StockQuoteHandlerBase, UserInfoField
        if futu.__version__ != '10.11.7108':
            raise RuntimeError('K-line adapter requires futu-api==10.11.7108')
        SysConfig.enable_console_log(False)
        SysConfig.set_all_thread_daemon(True)
        with socket.create_connection(('127.0.0.1', 11111), timeout=3):
            pass
        ctx = OpenQuoteContext(host='127.0.0.1', port=11111)
        source = self
        connection_generation = self.connection_generation + 1

        class Klines(CurKlineHandlerBase):
            def on_recv_rsp(self, pb):
                if source.connection_generation != connection_generation: return 0, []
                try:
                    code = ('HK.' if pb.s2c.security.market == 1 else 'US.') + pb.s2c.security.code
                    with source.lock:
                        targets = [copy.deepcopy(v) for v in source.items.values() if v['code'] == code and TYPES[v['work']['interval']][1] == pb.s2c.klType]
                    for target in targets:
                        raw = raw_response(pb, 'push', code, target['work']['interval'])
                        raw['_attempt'] = target['work'].get('_attempt')
                        raw['_connection'] = connection_generation
                        source.events.put(('push', target['work']['seriesId'], target['work']['epoch'], raw))
                except Exception:
                    source.events.overflow = True
                return 0, []

        class Quotes(StockQuoteHandlerBase):
            def on_recv_rsp(self, pb):
                if source.connection_generation != connection_generation: return 0, []
                if pb.retType != 0:
                    return -1, []
                for row in pb.s2c.basicQotList:
                    code = ('HK.' if row.security.market == 1 else 'US.') + row.security.code
                    at = futu_time(row.updateTime, code)
                    try:
                        q = {'last': number(row.curPrice), 'previousSessionClose': number(row.lastClosePrice, zero=True),
                             'quoteAt': at, 'receivedAt': utcnow(), 'timeBasis': 'source' if at else 'received'}
                    except ValueError:
                        continue
                    with source.lock:
                        targets = [copy.deepcopy(v) for v in source.items.values() if v['code'] == code]
                    for target in targets:
                        source.events.put(('quote', target['work']['seriesId'], target['work']['epoch'], dict(q, currency=target['identity']['currency'], _attempt=target['work'].get('_attempt'), _connection=connection_generation)))
                return 0, []

        ctx.set_handler(Klines()); ctx.set_handler(Quotes())
        ret, rights = ctx.get_user_info(info_field=[UserInfoField.QOTRIGHT])
        if ret != 0:
            ctx.close()
            raise PermissionError('OpenD quote rights unavailable')
        self.ctx, self.rights = ctx, rights
        self.rights_checked = time.monotonic()
        self.items.clear();self.owned.clear()
        self.connection_generation += 1
        if self.connection_generation>1:self.events.put(('reset','*','',self.connection_generation))
        self.health()

    def health(self):
        if not self.ctx:
            return False
        try:ret, state = self.ctx.get_global_state()
        except Exception:
            self.online=False;return False
        self.online = ret == 0 and bool(state.get('qot_logined'))
        if self.online:
            self.global_state = state
            if time.monotonic() - self.rights_checked >= 60:
                from futu import UserInfoField
                try:
                    ret, rights = self.ctx.get_user_info(info_field=[UserInfoField.QOTRIGHT])
                    self.rights = rights if ret == 0 else {}
                except Exception:
                    self.rights = {}
                self.rights_checked = time.monotonic()
        return self.online

    def permission(self, work):
        rights = self.rights.get('hk_qot_right' if work['instrument']['market'] == 'HK' else 'us_qot_right')
        return 'realtime' if rights in ('LV1', 'LV2', 'LV3') else 'unknown'

    def phase(self, work):
        state = self.global_state.get('market_hk' if work['instrument']['market'] == 'HK' else 'market_us')
        return 'open' if state in ('MORNING', 'AFTERNOON') else 'lunch' if state == 'REST' else 'auction' if state == 'AUCTION' else 'closed' if state in ('CLOSED', 'NONE', 'PRE_MARKET_BEGIN', 'PRE_MARKET_END', 'AFTER_HOURS_BEGIN', 'AFTER_HOURS_END', 'NIGHT_OPEN', 'NIGHT_END') else 'unknown'

    def calendar(self,code,start,end):
        key=(code,start,end)
        if key not in self.calendar_cache:
            days=[]; cursor=datetime.fromisoformat(start).date(); through=datetime.fromisoformat(end).date()
            while cursor<=through:
                stop=min(through,cursor+timedelta(days=364))
                ret,page=self.ctx.request_trading_days(code=code,start=cursor.isoformat(),end=stop.isoformat())
                if ret!=0:source_failure(page)
                days.extend(page);cursor=stop+timedelta(days=1)
            self.calendar_cache[key]=days
        return self.calendar_cache[key]

    def prepare(self, work):
        self.connect()
        stock, iv = work['instrument'], work['interval']
        code = ('HK.' if stock['market'] == 'HK' else 'US.') + stock['code']
        from futu import Market, SecurityType, Session, SubType
        ret, rows = self.ctx.get_stock_basicinfo(Market.HK if stock['market'] == 'HK' else Market.US, SecurityType.STOCK, code_list=[code])
        if ret != 0 or len(rows) != 1:
            raise ValueError('Provider ordinary-share metadata unavailable')
        ret, actions = self.ctx.get_rehab(code)
        if ret != 0:
            raise ValueError('Provider adjustment metadata unavailable')
        actions = [a for a in actions.to_dict('records') if str(a['ex_div_date'])[:10] <= datetime.now(ZoneInfo('Asia/Hong_Kong' if stock['market'] == 'HK' else 'America/New_York')).date().isoformat()]
        source = identity(stock, rows.to_dict('records')[0], actions)
        permission = self.permission(work)
        # Reuse QUOTE across intervals on this connection, without touching any
        # subscriptions owned by the holdings collector or another destination.
        needed = [TYPES[iv][0]] + ([] if (code, SubType.QUOTE) in self.owned else [SubType.QUOTE])
        with self.lock:
            self.items[work['seriesId']] = {'work': copy.deepcopy(work), 'code': code, 'identity': source}
        ret, message = self.ctx.subscribe([code], needed, is_first_push=True, subscribe_push=True, extended_time=False, session=Session.RTH)
        if ret != 0:
            raise PermissionError('Native K-line subscription rejected: ' + str(message)[:120])
        for subtype in needed:
            self.owned.setdefault((code, subtype),time.monotonic())
        current = query(self.ctx, 'current', code, iv)['rows']
        today = datetime.now(ZoneInfo(source['timeZone'])).date()
        calendar = self.calendar(code,(today-timedelta(days=20)).isoformat(),(today+timedelta(days=40)).isoformat())
        try:
            semantics = infer_semantics(current, iv, calendar)
        except ValueError:
            semantics = None  # Cold recent caches may not include the opening.
        # Corporate-action samples use the same native source. Failure only
        # disables continuous updates; readable QFQ history remains available.
        checks = self.metadata.get((code, source['factorFingerprint']))
        if checks is None:
            checks = {'cashDividend':False,'split':False}
            # Rounded corporate-action factors are useful audit evidence, but
            # cannot prove equality at source precision. Verify native QFQ on
            # both sides of each event against the same provider's current
            # monthly cache, and show that the adjusted pre-event prices differ
            # from the explicitly requested unadjusted series.
            try:
                audit_type='K_MON'
                if (code,audit_type) not in self.owned:
                    ret,message=self.ctx.subscribe([code],[audit_type],is_first_push=True,subscribe_push=True,extended_time=False,session=Session.RTH)
                    if ret!=0:source_failure(message)
                    self.owned.setdefault((code,audit_type),time.monotonic())
                months=query(self.ctx,'current',code,'month')['rows']
                for flag,field in [('cashDividend','per_cash_div'),('split','split_ratio')]:
                    candidates=[a for a in actions if optional_decimal(a.get(field)) is not None and (optional_decimal(a.get(field))>0 if flag=='cashDividend' else optional_decimal(a.get(field)) not in (0,1))]
                    if not candidates:continue
                    event=sorted(candidates,key=lambda a:str(a['ex_div_date']))[-1]
                    event_date=datetime.fromisoformat(str(event['ex_div_date'])[:10]).date()
                    first=event_date.replace(day=1)
                    before=(first-timedelta(days=1)).replace(day=1)
                    after=(first.replace(year=first.year+1,month=1) if first.month==12 else first.replace(month=first.month+1))-timedelta(days=1)
                    if after>=today:continue  # This event month is not confirmed yet.
                    adjusted=query(self.ctx,'history',code,'month',before.isoformat(),after.isoformat())['rows']
                    plain=query(self.ctx,'history',code,'month',before.isoformat(),after.isoformat(),autype='None')['rows']
                    targets=[r for r in adjusted if r['time'][:7] in (before.isoformat()[:7],first.isoformat()[:7])]
                    current_by={r['time']:r for r in months}
                    if any(r['time'] not in current_by for r in targets):
                        time.sleep(.4)
                        months=query(self.ctx,'current',code,'month')['rows']
                        current_by={r['time']:r for r in months}
                    fields=('open','high','low','close','volumeShares')
                    exact=len(targets)==2 and all(r['time'] in current_by and all(r[k] is not None and current_by[r['time']][k] is not None and Decimal(r[k])==Decimal(current_by[r['time']][k]) for k in fields) for r in targets)
                    plain_by={r['time']:r for r in plain}
                    changed=any(r['time'].startswith(before.isoformat()[:7]) and r['time'] in plain_by and r['close'] is not None and plain_by[r['time']]['close'] is not None and Decimal(r['close'])!=Decimal(plain_by[r['time']]['close']) for r in targets)
                    checks[flag]=bool(exact and changed)
            except Exception:
                pass
            self.metadata[(code, source['factorFingerprint'])] = checks
        source['evidence'].update(checks)
        return {'identity': source, 'current': current, 'permission': permission, 'code': code, 'semantics': semantics, 'calendar': calendar,'listingDate':str(rows.to_dict('records')[0].get('listing_date',''))[:10]}

    def history(self, work, task, prepared):
        source, iv, code = prepared['identity'], work['interval'], prepared['code']
        today = datetime.now(ZoneInfo(source['timeZone'])).date()
        days = 7 if iv.endswith('m') else 730 if iv == 'day' else 3650
        zone = ZoneInfo(source['timeZone'])
        boundary = task.get('through') or task.get('before')
        through_date = (datetime.fromisoformat(boundary.replace('Z','+00:00')).astimezone(zone)-timedelta(microseconds=1)).date() if boundary else today
        start_date = datetime.fromisoformat(task['from'].replace('Z','+00:00')).astimezone(zone).date() if task.get('from') else through_date-timedelta(days=days)
        fixed_bounds = bool(task.get('from') and task.get('through'))
        if not fixed_bounds and task['kind'] == 'recover' and iv in ('week', 'month'):
            start_date -= timedelta(days=40 if iv == 'month' else 14)
        # All pages retain the exact same request bounds and basis.
        from_at = datetime.combine(start_date, datetime.min.time(), ZoneInfo(source['timeZone'])).astimezone(ZoneInfo('UTC')).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        through = datetime.combine(through_date+timedelta(days=1), datetime.min.time(), ZoneInfo(source['timeZone'])).astimezone(ZoneInfo('UTC')).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        if fixed_bounds:
            # A prior accepted page already includes the week/month overlap.
            # Native queries use local dates, but the work envelope is UTC.
            from_at, through = task['from'], task['through']
        calendar_end = through_date+timedelta(days=40) if iv in ('week','month') else through_date
        calendar = self.calendar(code,start_date.isoformat(),calendar_end.isoformat())
        page_calendar = list({d['time']:d for d in prepared['calendar']+calendar}.values())
        key, page, all_raw, count, all_gaps = None, 0, [], 0, []
        while True:
            result = query(self.ctx, 'history', code, iv, start_date.isoformat(), through_date.isoformat(), key)
            raw, key = result['rows'], result['next']
            all_raw.extend(raw); count += len(raw)
            if len(all_raw) > 2000:
                all_raw = all_raw[-2000:]
            if prepared['semantics'] is None:
                prepared['semantics'] = infer_semantics(raw, iv, calendar)
            source['evidence']['history'] = True
            comparison = compare_overlap(all_raw, prepared['current'])
            prepared['_comparison'] = comparison
            if comparison != 'insufficient': source['evidence']['current'] = comparison == 'matched'
            bars, gaps = [], []
            for r in raw:
                try:
                    bar = normalize(r, iv, source, calendar, prepared['semantics'], historical=True)
                    if from_at <= bar['periodStart'] < through:
                        bars.append(bar)
                except OpeningAuction:
                    # Keep auction evidence outside the regular slot grid.
                    at = futu_time(r['time'], code)
                    if not at: raise
                    start = (datetime.fromisoformat(at.replace('Z','+00:00'))-timedelta(minutes=1)).isoformat(timespec='milliseconds').replace('+00:00','Z')
                    if from_at <= start < through:
                        gaps.append({'from':start,'to':at,'kind':'unknown','reason':'独立开市竞价点，未纳入常规柱'})
                except ValueError:
                    # An unlocatable label fails the task instead of guessing.
                    gap = normalized_gap(r, iv, source, calendar, prepared['semantics'])
                    if from_at <= gap['from'] < through:
                        gaps.append(gap)
            all_gaps.extend(gaps)
            if len(all_gaps) > 128:
                raise ValueError('History gap coverage exceeds protocol capacity; unpublished')
            yield {'_attempt': work.get('_attempt'), '_connection': self.connection_generation, 'comparison': comparison, 'history': {'taskId': task['id'], 'page': page, 'done': key is None, 'exhausted': key is None and bool(prepared['listingDate']) and start_date.isoformat()<=prepared['listingDate'],
                               'from': from_at, 'through': through, 'bars': bars}, 'gaps': all_gaps, 'identity': copy.deepcopy(source),
                   'expectedSlots':expected_slots(sorted([d for d in page_calendar if d['time']<=today.isoformat()],key=lambda d:d['time'])[-3:],iv,source['timeZone'])[-2000:]}
            page += 1
            if key is None:
                break
            if page >= 128:
                raise RuntimeError('Source history pagination capacity exceeded')

    def collect(self, work, events):
        try:
            prepared = self.prepare(work)
            prepared['_attempt'] = work.get('_attempt')
            prepared['_connection'] = self.connection_generation
            events.put(('prepared', work['seriesId'], work['epoch'], copy.deepcopy(prepared)))
            for task in work['tasks']:
                if task['page']:
                    if work.get('capabilities',{}).get('restartHistory'):
                        events.put(('restart', work['seriesId'], work['epoch'], {'taskId':task['id'], 'expectedPage':task['page'], 'generation':work['generation'], '_attempt':work.get('_attempt'), '_connection':self.connection_generation}))
                    else:
                        raise HistoryLeaseRestart('History restart capability unavailable; waiting for a new lease')
                    continue
                for event in self.history(work, task, prepared):
                    events.queue.put(('history', work['seriesId'], work['epoch'], event), timeout=10)
            events.put(('ready', work['seriesId'], work['epoch'], prepared))
        except Exception as error:
            failed = status('denied' if isinstance(error, PermissionError) else 'waiting' if isinstance(error,SourceRateLimit) else 'error',
                            '行情权限不足' if isinstance(error,PermissionError) else '行情额度或请求频率受限，稍后重试' if isinstance(error,SourceRateLimit) else '行情来源暂不可用：'+type(error).__name__)
            failed['_attempt'] = work.get('_attempt')
            failed['_connection'] = self.connection_generation
            failed['_leaseRestart'] = isinstance(error,HistoryLeaseRestart)
            events.put(('failure', work['seriesId'], work['epoch'], failed))

    def recycle(self, active):
        from futu import SubType
        with self.lock:
            self.items = {k: v for k, v in self.items.items() if k in active}
            needed = {(v['code'], TYPES[v['work']['interval']][0]) for v in self.items.values()}
            needed |= {(v['code'], SubType.QUOTE) for v in self.items.values()}
        for key, created in list(self.owned.items()):
            if key not in needed and time.monotonic()-created >= 60:
                ret, _ = self.ctx.unsubscribe([key[0]], [key[1]], unsubscribe_all=False)
                if ret == 0:
                    del self.owned[key]

    def close(self):
        if self.ctx:
            self.ctx.close(); self.ctx = None



def stock_kline_loop(site, stop, once=False):
    events = Coalescer()
    source = OpenDSource(events)
    collector_id = getattr(site, 'collector_id', None) or 'kline-'+uuid.uuid4().hex
    lock, plans, states, running = RLock(), {}, {}, set()
    lease_restart_after = 0
    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='kline-history')

    def fresh():
        return {'bars': {}, 'rawBuffer': {}, 'history': [], 'identity': None, 'quote': None,
                'status': status(), 'gaps': [], 'expectedSlots': [], 'lastSent': 0,
                'prepared': None, 'retryBody': None, 'attempted': 0, 'pushVerified': False,'awaitingRevision':False,
                'retryAfter': 0, 'attempt': 0, 'restart': [], 'frozen': False, 'frozenAttempt': -1, 'restartFailures': 0, 'stoppedTasks': None}

    def finished(_, key):
        with lock:
            running.discard(key)

    def invalidate_connection(state, message, invalidate_attempt=True):
        # Drop old evidence and queued payloads together, including a lost-ACK
        # retry. The next work response supplies the authoritative nextBatch.
        attempt = state['attempt'] + int(invalidate_attempt)
        history = bool(state['identity'])
        state.clear()
        state.update(fresh(),attempt=attempt,status=status('disconnected',message,history))

    def manage():
        health_at = 0
        while not stop.is_set():
            with lock: pause = lease_restart_after-time.monotonic()
            if pause>0:
                stop.wait(min(2,pause));continue
            try:
                reply = site.request('stock-kline/work', {'collectorId': collector_id})
                with lock:
                    desired = {w['seriesId']: w for w in reply['work']}
                    for key in list(plans):
                        if key not in desired:
                            del plans[key]; states.pop(key, None)
                    for key, work in desired.items():
                        old = plans.get(key)
                        if old and old['epoch'] == work['epoch']:
                            work['nextBatch'] = max(old['nextBatch'], work['nextBatch'])
                        else:
                            states[key] = fresh()
                        plans[key] = work
                        state = states[key]
                        tasks = tuple(t['id'] for t in work['tasks'])
                        if any(t.get('kind') == 'revision' for t in work['tasks']):
                            state['awaitingRevision'] = True
                        elif not tasks:
                            state['awaitingRevision'] = False
                        if state['stoppedTasks'] is not None and tasks!=state['stoppedTasks']:
                            state['stoppedTasks']=None;state['restartFailures']=0;state['retryAfter']=0;state['marker']=None
                        marker = (work['epoch'], tasks, tuple(t['page'] for t in work['tasks']) if not state['history'] and not state['retryBody'] else ())
                        needs_source = bool(tasks) or not state['prepared'] or state['status']['connection'] in ('disconnected','error')
                        if needs_source and state.get('marker') != marker and key not in running and not state['history'] and not state['retryBody'] and not state['restart'] and time.monotonic() >= state['retryAfter']:
                            running.add(key); state['marker'] = marker; state['attempted'] = time.monotonic()
                            state['attempt'] += 1
                            collect_work = copy.deepcopy(work); collect_work['_attempt'] = state['attempt']
                            future = pool.submit(source.collect, collect_work, events)
                            future.add_done_callback(lambda f, k=key: finished(f,k))
                if source.ctx and time.monotonic()-health_at >= 5:
                    online = source.health(); health_at = time.monotonic()
                    with lock:
                        for key, work in plans.items():
                            state = states[key]
                            state['status']['marketPhase'] = source.phase(work)
                            if not online:
                                invalidate_connection(state, 'OpenD 行情连接已断线')
                                state['retryAfter'] = time.monotonic()+5
                            elif state['prepared'] and source.permission(work) != state['prepared']['permission']:
                                invalidate_connection(state, '行情权限已变化，等待重新核对')
                    if not online and not running:
                        source.close()
                    elif online:
                        source.recycle(set(plans))
                if once:
                    return
                stop.wait(min(2, reply['nextPollMs']/1000))
            except HTTPError as error:
                if error.code in (401,403):
                    stop.set();return
                if error.code == 409:
                    # A revoked host waits for an explicit future assignment and
                    # releases old demand instead of retaining quote rights.
                    with lock:
                        plans.clear(); states.clear()
                    if not running:
                        source.close()
                if once:return
                stop.wait(5)
            except Exception as error:
                print(json.dumps({'event':'kline_work_retry','error_type':type(error).__name__}),flush=True)
                if once:return
                stop.wait(5)

    def activate(state,work):
        prepared = state['prepared']
        if not prepared or not state['identity']:
            return
        prepared['identity'] = state['identity']
        e = state['identity']['evidence']
        e['push'] = bool(e['push'] or state['pushVerified'])
        if state['frozen']:
            # A subsequent ready callback or push must not erase the request for
            # verification before the worker has seen it.
            state['status'] = status('backfilling','推送或复权证据待同源回补',e['history'])
            state['rawBuffer'].clear()
            return
        live = prepared['permission']=='realtime' and all(e[k] for k in ('history','current','push','cashDividend','split'))
        state['status'] = status('connected','同源前复权已核对' if live else '历史快照；历史、近期、推送及除权样本仍需分别核验',e['history'],live,source.phase(work),prepared['permission'])
        if live and prepared['semantics']:
            for raw in state['rawBuffer'].values():
                try:
                    bar = normalize(raw,work['interval'],state['identity'],prepared['calendar'],prepared['semantics'])
                    state['bars'][bar['barKey']] = bar
                except OpeningAuction:
                    # The independent auction print does not invalidate healthy
                    # regular-session pushes in this or any other series.
                    continue
                except ValueError:
                    try: state['gaps'].append(normalized_gap(raw,work['interval'],state['identity'],prepared['calendar'],prepared['semantics']))
                    except ValueError: pass
                    state['frozen']=True;state['identity']['evidence']['current']=False
                    state['frozenAttempt']=state['attempt']
                    state['status']=status('backfilling','推送字段待同源回补',e['history'])
                    state['marker']=None
            if state['frozen']:
                state['bars'].clear()
            state['rawBuffer'].clear()

    manager = Thread(target=manage,name='kline-demand',daemon=True)
    manager.start()
    try:
        while not stop.is_set():
            for _ in range(4096):
                try:kind,key,epoch,value=events.queue.get_nowait()
                except Empty:break
                with lock:
                    if kind=='reset':
                        for state in states.values():
                            # The collect() that opened the new connection is
                            # already running. Its generation-tagged events are valid.
                            invalidate_connection(state, 'OpenD 连接已重建，等待同源回补', invalidate_attempt=value is None)
                        continue
                    work,state=plans.get(key),states.get(key)
                    if not work or not state or work['epoch']!=epoch:continue
                    if isinstance(value,dict) and value.get('_attempt') is not None and value['_attempt']!=state['attempt']:continue
                    if isinstance(value,dict) and value.get('_connection') is not None and value['_connection']!=source.connection_generation:continue
                    if kind in ('prepared','ready'):
                        if state['identity'] and state['identity'].get('factorFingerprint')!=value['identity'].get('factorFingerprint'):
                            state['bars'].clear();state['rawBuffer'].clear();state['pushVerified']=False
                        state['prepared']=value;state['identity']=merge_live_identity(state['identity'],value['identity'],value.get('_comparison','insufficient'))
                        today=datetime.now(ZoneInfo(value['identity']['timeZone'])).date().isoformat()
                        state['expectedSlots']=expected_slots(sorted([d for d in value['calendar'] if d['time']<=today],key=lambda d:d['time'])[-3:],work['interval'],value['identity']['timeZone'])[-2000:]
                        activate(state,work)
                    elif kind=='history':
                        comparison=value.get('comparison','insufficient')
                        state['identity']=merge_live_identity(state['identity'],value['identity'],comparison)
                        if comparison=='conflict':
                            state['frozen']=True;state['frozenAttempt']=state['attempt'];state['marker']=None;state['retryAfter']=time.monotonic()+5
                            state['history'].clear();state['bars'].clear();activate(state,work);continue
                        elif comparison=='matched' and state['attempt']>state['frozenAttempt']:state['frozen']=False
                        value['identity']=copy.deepcopy(state['identity'])
                        value['identity']['evidence']['push'] |= state['pushVerified']
                        # Page-only gaps/slots must never escape on a heartbeat.
                        state['history'].append(value)
                        activate(state,work)
                    elif kind=='restart':
                        state['restart'].append({k:v for k,v in value.items() if not k.startswith('_')})
                    elif kind=='quote':state['quote']={k:v for k,v in value.items() if not k.startswith('_')}
                    elif kind=='push':
                        state['pushVerified']=True
                        for raw in value['rows']:
                            state['rawBuffer'][raw['time']]=raw
                        if len(state['rawBuffer'])>500:
                            events.overflow=True
                            state['rawBuffer']=dict(list(state['rawBuffer'].items())[-500:])
                        activate(state,work)
                    elif kind=='failure':
                        if state['identity']:state['identity']['evidence'].update(current=False,push=False)
                        state['bars'].clear();state['rawBuffer'].clear()
                        state['pushVerified']=False
                        if value.get('_leaseRestart'):
                            lease_restart_after=max(lease_restart_after,time.monotonic()+max(0,(work['leaseUntil']-int(time.time()*1000))/1000)+.25)
                        state['status']={k:v for k,v in value.items() if not k.startswith('_')};state['marker']=None;state['retryAfter']=time.monotonic()+(30 if value['connection'] in ('waiting','denied') else 5)
            outbound=[]
            with lock:
                for key,work in plans.items():
                    state=states[key]
                    if events.overflow:
                        state['status']=status('backfilling','推送覆盖不完整，等待同源历史回补',bool(work['historyStart']))
                        state['marker']=None;state['retryAfter']=time.monotonic()+5
                    if not state['retryBody'] and not state['history'] and not state['bars'] and not state['restart'] and time.monotonic()-state['lastSent']<4:continue
                    if work['leaseUntil']<=int(time.time()*1000):continue
                    event=state['history'][0] if state['history'] else None
                    if state['awaitingRevision'] and not (event or state['restart'] or state['retryBody']):continue
                    body=state['retryBody'] or {'collectorId':collector_id,'seriesId':key,'epoch':work['epoch'],'batch':work['nextBatch'],
                        'receivedAt':utcnow(),'identity':copy.deepcopy(event['identity'] if event else state['identity']),
                        'status':dict(state['status']),'quote':copy.deepcopy(state['quote']),
                        'bars':[] if event or not state['status']['liveAvailable'] else list(state['bars'].values())[:500],
                        'gaps':copy.deepcopy(event['gaps'] if event else state['gaps']),
                        'expectedSlots':list(event['expectedSlots'] if event else state['expectedSlots']),
                        **({'history':event['history']} if event else {})}
                    if not state['retryBody'] and event and state['identity'] and {k:v for k,v in event['identity'].items() if k!='evidence'}=={k:v for k,v in state['identity'].items() if k!='evidence'}:
                        body['identity']['evidence']=copy.deepcopy(state['identity']['evidence'])
                    if not state['retryBody'] and state['restart'] and not state['history'] and key not in running:
                        body={k:body[k] for k in ('collectorId','seriesId','epoch','batch','receivedAt')}
                        body['restartHistory']=state['restart'][0]
                    outbound.append((key,work['epoch'],body,state['attempt'],getattr(source,'connection_generation',None)))
            # Network I/O never holds the state lock. Demand lease renewals and
            # OpenD callbacks continue while a slow upload waits for its receipt.
            for key,epoch,body,attempt,connection in outbound:
                error_code=None;accepted=False;reason=None
                with lock:
                    if states.get(key,{}).get('attempt')!=attempt or connection!=getattr(source,'connection_generation',None):continue
                try:site.request('stock-kline/ingest',body);accepted=True
                except HTTPError as error:
                    error_code=error.code
                    if error_code==409:
                        try:reason=json.loads(error.read(4096)).get('error')
                        except (ValueError,AttributeError,OSError):pass
                except Exception:pass
                with lock:
                    work,state=plans.get(key),states.get(key)
                    if not work or not state or work['epoch']!=epoch:continue
                    if state['attempt']!=attempt or connection!=getattr(source,'connection_generation',None):continue
                    if accepted:
                        events.forwarded+=len(body.get('bars',[]))
                        work['nextBatch']=max(work['nextBatch'],body['batch']+1)
                        state['lastSent']=time.monotonic();state['retryBody']=None
                        if 'restartHistory' in body:
                            state['restart'].pop(0);state['marker']=None;state['restartFailures']=0
                        elif 'history' in body:
                            if state['history'] and state['history'][0]['history']['taskId']==body['history']['taskId'] and state['history'][0]['history']['page']==body['history']['page']:state['history'].pop(0)
                            if body['history']['done']:state['awaitingRevision']=False
                            confirmed={b['barKey'] for b in body['history']['bars'] if b['state']=='confirmed'}
                            state['gaps']=[g for g in state['gaps'] if g['from'] not in confirmed]
                        else:
                            state['gaps'].clear()
                            for bar in body.get('bars',[]):
                                if state['bars'].get(bar['barKey'])==bar:state['bars'].pop(bar['barKey'],None)
                    elif error_code in (401,403):stop.set();return
                    elif error_code in (409,422):
                        state['retryBody']=None;state['bars'].clear();state['history'].clear();state['restart'].clear();state['marker']=None
                        state['lastSent']=time.monotonic();state['retryAfter']=time.monotonic()+5
                        if reason in ('REBUILD_REQUIRED','REBUILD_INCOMPLETE'):
                            state['awaitingRevision']=True
                            if reason=='REBUILD_REQUIRED':state['retryAfter']=0
                        if 'restartHistory' in body:
                            state['restartFailures']+=1
                            if state['restartFailures']>=3:
                                state['stoppedTasks']=tuple(t['id'] for t in work['tasks']);state['retryAfter']=float('inf')
                                state['status']=status('error','历史恢复尚未完成，保留上次数据；可稍后重新打开图表',bool(work['historyStart']))
                    else:state['retryBody']=body
            events.overflow=False
            if once and not manager.is_alive() and not running and events.queue.empty() and not any(s['history'] or s['bars'] or s['restart'] or s['retryBody'] for s in states.values()):return
            stop.wait(.2)
    finally:
        manager.join(timeout=3)
        pool.shutdown(wait=False,cancel_futures=True)
        source.close()
