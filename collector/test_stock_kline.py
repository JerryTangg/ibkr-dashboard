import copy
import json
from pathlib import Path
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import URLError

from stock_kline_source import adjustment_checks, comparable, compare_overlap, merge_live_identity, expected_slots, infer_semantics, normalize, query, raw_response
from stock_kline_feed import Coalescer, OpenDSource, stock_kline_loop


class StockKlineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from futu.common.pb import Qot_RequestHistoryKL_pb2, Qot_GetKL_pb2, Qot_UpdateKL_pb2
        cls.classes = {'history':Qot_RequestHistoryKL_pb2.Response,'current':Qot_GetKL_pb2.Response,'push':Qot_UpdateKL_pb2.Response}
        cls.wire = json.loads((Path(__file__).parents[1]/'tests/fixtures/stock-kline-wire.json').read_text())

    def decode(self,kind='history',name=None):
        return self.classes[kind].FromString(bytes.fromhex(self.wire[name or kind]))

    def test_fixed_wire_preserves_missing_zero_blank_and_signed_qfq_for_all_three_paths(self):
        for kind in self.classes:
            rows=raw_response(self.decode(kind),kind,'HK.00700','5m')['rows']
            self.assertEqual(rows[0]['volumeShares'],'124000')
            self.assertIsNone(rows[1]['volumeShares'])
            self.assertFalse(rows[1]['fields']['volume'])
            self.assertEqual(rows[2]['volumeShares'],'0')
            self.assertTrue(rows[2]['fields']['hpVolume'])
            self.assertTrue(rows[3]['blank'])
            self.assertIsNone(rows[3]['open'])
            self.assertEqual(rows[4]['close'],'-1.0')
        with self.assertRaises(ValueError):raw_response(self.decode('push','wrong_adjustment'),'push','HK.00700','5m')
        with self.assertRaises(ValueError):raw_response(self.decode('push'),'push','HK.00005','5m')

    def test_direct_native_history_keeps_normalized_day_end_and_regular_session(self):
        test=self
        class Context:
            _OpenQuoteContext__security_firm='N/A'
            def get_sync_conn_id(self):return 1
            def _get_sync_query_processor(self,pack,decode):
                def run(**args):
                    self.args=args
                    return decode(test.decode())
                return run
        ctx=Context();result=query(ctx,'history','HK.00700','5m','2026-12-11','2026-12-11')
        self.assertEqual(ctx.args['start_date'],'2026-12-11 00:00:00')
        self.assertEqual(ctx.args['end_date'],'2026-12-11 23:59:59')
        self.assertEqual(ctx.args['session'],'RTH')
        self.assertFalse(ctx.args['extended_time']);self.assertEqual(len(result['rows']),5)

    def test_native_end_labels_handle_hk_short_hour_us_dst_and_half_day(self):
        source={'timeZone':'Asia/Hong_Kong'}
        raw=raw_response(self.decode(),'history','HK.00700','5m')['rows'][0]
        raw={**raw,'time':'2026-12-11 12:00:00'}
        cal=[{'time':'2026-12-11','trade_date_type':'WHOLE'}]
        bar=normalize(raw,'60m',source,cal,'end',True)
        self.assertEqual(bar['periodStart'],'2026-12-11T03:30:00.000Z')
        self.assertEqual(bar['periodEnd'],'2026-12-11T04:00:00.000Z')
        with self.assertRaises(ValueError):normalize({**raw,'time':'2026-12-11 13:00:00'},'60m',source,cal,'end')
        for date,start in [('2026-03-09','13:30'),('2026-11-02','14:30')]:
            b=normalize({**raw,'time':date+' 10:30:00'},'60m',{'timeZone':'America/New_York'},[{'time':date,'trade_date_type':'WHOLE'}],'end')
            self.assertIn('T'+start,b['periodStart'])
        half=normalize({**raw,'time':'2026-11-27 13:00:00'},'60m',{'timeZone':'America/New_York'},[{'time':'2026-11-27','trade_date_type':'MORNING'}],'end')
        self.assertEqual(half['periodStart'],'2026-11-27T17:30:00.000Z');self.assertEqual(half['periodEnd'],'2026-11-27T18:00:00.000Z')

    def test_calendar_slots_exclude_lunch_half_day_afternoon_and_holidays(self):
        cal=[{'time':'2026-12-11','trade_date_type':'MORNING'}]
        slots=expected_slots(cal,'60m','Asia/Hong_Kong')
        self.assertEqual(slots,['2026-12-11T01:30:00.000Z','2026-12-11T02:30:00.000Z','2026-12-11T03:30:00.000Z'])
        self.assertEqual(expected_slots([],'1m','America/New_York'),[])
        self.assertEqual(len(expected_slots([{'time':'2026-11-27','trade_date_type':'MORNING'}],'1m','America/New_York')),210)

    def test_week_month_close_and_hk_closing_auction_use_exchange_calendar(self):
        raw=raw_response(self.decode(),'history','HK.00700','5m')['rows'][0]
        cal=[{'time':'2026-12-11','trade_date_type':'WHOLE'},{'time':'2026-12-31','trade_date_type':'WHOLE'},{'time':'2027-01-04','trade_date_type':'WHOLE'}]
        last=normalize({**raw,'time':'2026-12-11 16:00:00'},'5m',{'timeZone':'Asia/Hong_Kong'},cal,'end')
        self.assertEqual(last['periodStart'],'2026-12-11T07:55:00.000Z');self.assertEqual(last['periodEnd'],'2026-12-11T08:10:00.000Z')
        week=normalize({**raw,'time':'2026-12-07 00:00:00'},'week',{'timeZone':'Asia/Hong_Kong'},cal)
        month=normalize({**raw,'time':'2026-12-01 00:00:00'},'month',{'timeZone':'Asia/Hong_Kong'},cal)
        self.assertEqual(week['periodEnd'],'2026-12-11T08:10:00.000Z');self.assertEqual(month['periodEnd'],'2026-12-31T08:10:00.000Z')

    def test_cash_split_decimal_factors_and_missing_overlap_do_not_fabricate_basis(self):
        actions=[{'ex_div_date':'2020-08-31','forward_adj_factorA':'.25','forward_adj_factorB':'0','split_ratio':'4','per_cash_div':float('nan')},
                 {'ex_div_date':'2024-01-01','forward_adj_factorA':'1','forward_adj_factorB':'-1','split_ratio':float('nan'),'per_cash_div':'1'}]
        self.assertEqual(adjustment_checks(actions,[{'date':'2020-08-28','raw':'100','adjusted':'24'}]),{'cashDividend':True,'split':True})
        with self.assertRaises(ValueError):adjustment_checks(actions,[{'date':'2020-08-28','raw':'100','adjusted':'25'}])
        self.assertEqual(adjustment_checks(actions,[]),{'cashDividend':False,'split':False})
        rows=raw_response(self.decode(),'history','HK.00700','5m')['rows'];self.assertFalse(comparable(rows,rows[:1]))
        queue=Coalescer(1);queue.put(('one',));queue.put(('two',));self.assertTrue(queue.overflow)

    def runtime_fixture(self):
        identity={'provider':'futu','providerCode':'HK.00700','currency':'HKD','timeZone':'Asia/Hong_Kong','evidence':{k:True for k in ('history','current','push','cashDividend','split')}}
        work={'seriesId':'synthetic-series','epoch':'test-epoch','nextBatch':1,'leaseUntil':int(time.time()*1000)+60000,'instrument':{'market':'HK'},'interval':'5m','historyStart':None,'tasks':[]}
        class Source:
            ctx=None
            def __init__(self,events):self.events=events
            def phase(self,w):return 'open'
            def close(self):pass
            def collect(self,w,events):
                events.put(('ready',w['seriesId'],w['epoch'],{'identity':copy.deepcopy(identity),'calendar':[{'time':'2026-12-11','trade_date_type':'WHOLE'}],'semantics':'end','permission':'realtime'}))
        return Source,work

    def test_slow_upload_does_not_block_demand_lease_renewal(self):
        Source,work=self.runtime_fixture();stop=threading.Event()
        class Site:
            work_calls=0
            renewed_during_upload=False
            def request(self,path,body):
                if path.endswith('/work'):
                    self.work_calls+=1
                    return {'work':[copy.deepcopy(work)],'nextPollMs':2000}
                before=self.work_calls
                until=time.monotonic()+3.5
                while self.work_calls==before and time.monotonic()<until:time.sleep(.02)
                self.renewed_during_upload=self.work_calls>before;stop.set();return {'accepted':True}
        site=Site()
        with patch('stock_kline_feed.OpenDSource',Source):stock_kline_loop(site,stop)
        self.assertTrue(site.renewed_during_upload)

    def test_lost_receipt_retries_the_exact_same_batch_and_timestamp(self):
        Source,work=self.runtime_fixture();stop=threading.Event()
        class Site:
            bodies=[]
            def request(self,path,body):
                if path.endswith('/work'):return {'work':[copy.deepcopy(work)],'nextPollMs':2000}
                self.bodies.append(copy.deepcopy(body))
                if len(self.bodies)==1:raise URLError('Synthetic lost response')
                stop.set();return {'accepted':True}
        site=Site()
        with patch('stock_kline_feed.OpenDSource',Source):stock_kline_loop(site,stop)
        self.assertEqual(len(site.bodies),2);self.assertEqual(site.bodies[0],site.bodies[1])

    def test_recycling_releases_only_owned_expired_subscriptions_and_reuses_quote(self):
        source=OpenDSource(Coalescer())
        class Context:
            released=[]
            def unsubscribe(self,codes,types,unsubscribe_all=False):self.released.append((codes,types,unsubscribe_all));return 0,None
        source.ctx=Context();now=time.monotonic()
        source.owned={('HK.00700','K_1M'):now-65,('HK.00700','K_5M'):now-65,('HK.00700','QUOTE'):now-65,('US.AAPL','K_DAY'):now-10}
        source.items={'active':{'code':'HK.00700','work':{'interval':'5m'}}}
        source.recycle({'active'})
        self.assertEqual(source.ctx.released,[(['HK.00700'],['K_1M'],False)])
        self.assertIn(('HK.00700','QUOTE'),source.owned);self.assertIn(('US.AAPL','K_DAY'),source.owned)

class TimestampBoundaryTests(unittest.TestCase):
    def test_nonzero_history_page_requests_a_new_task_only_with_server_capability(self):
        source=OpenDSource(Coalescer());source.prepare=lambda work:{'identity':{'evidence':{}}}
        work={'seriesId':'synthetic','epoch':'epoch','generation':1,'tasks':[{'id':'old','page':1}]}
        for capable in [True,False]:
            events=Coalescer();source.collect({**work,'capabilities':{'restartHistory':capable}},events)
            result=[]
            while not events.queue.empty():result.append(events.queue.get_nowait())
            kinds=[item[0] for item in result]
            if capable:
                self.assertIn('restart',kinds)
                restart=next(item[3] for item in result if item[0]=='restart')
                self.assertEqual(restart['taskId'],'old');self.assertEqual(restart['expectedPage'],1)
            else:
                self.assertIn('failure',kinds);self.assertNotIn('restart',kinds)
                self.assertTrue(next(item[3] for item in result if item[0]=='failure')['_leaseRestart'])

    def test_old_server_recovery_stops_renewing_until_the_existing_lease_expires(self):
        Source,work=StockKlineTests.runtime_fixture(self)
        work.update(tasks=[{'id':'old','page':1}],leaseUntil=int(time.time()*1000)+2800)
        stop=threading.Event()
        class LegacySource(Source):
            def collect(self,w,events):
                if w['epoch']=='test-epoch':
                    events.put(('failure',w['seriesId'],w['epoch'],{'connection':'error','permission':'unknown','marketPhase':'unknown','reason':'Synthetic legacy restart','historyAvailable':False,'liveAvailable':False,'delaySeconds':None,'_leaseRestart':True}))
                else:super().collect(w,events)
        class Site:
            times=[]
            def request(self,path,body):
                if path.endswith('/work'):
                    self.times.append(int(time.time()*1000))
                    next_work=copy.deepcopy(work)
                    if len(self.times)>1:next_work.update(epoch='new-epoch',tasks=[],leaseUntil=int(time.time()*1000)+12000)
                    return {'work':[next_work],'nextPollMs':2000}
                self_test.assertNotIn('restartHistory',body)
                if body['epoch']=='new-epoch' and body['status']['liveAvailable']:stop.set()
                return {'accepted':True}
        self_test=self;site=Site();timer=threading.Timer(8,stop.set);timer.start()
        try:
            with patch('stock_kline_feed.OpenDSource',LegacySource):stock_kline_loop(site,stop)
        finally:timer.cancel()
        self.assertGreaterEqual(len(site.times),2)
        self.assertGreater(site.times[1],work['leaseUntil'])
    def test_overlap_evidence_is_three_state_and_old_pages_do_not_revoke_live_proof(self):
        row = lambda t, close='10': {'time':t,'blank':False,'open':'10','high':'11','low':'9','close':close,'volumeShares':'0'}
        current = [row(str(i)) for i in range(3)]
        self.assertEqual(compare_overlap([row('old')], current), 'insufficient')
        self.assertEqual(compare_overlap(current, current), 'matched')
        self.assertEqual(compare_overlap([row('0','11')], current), 'conflict')
        proof = {'providerCode':'HK.00700','factorFingerprint':'synthetic','evidence':{k:True for k in ('history','current','push','cashDividend','split')}}
        old = copy.deepcopy(proof); old['evidence']['current'] = False
        self.assertTrue(merge_live_identity(proof, old)['evidence']['current'])
        self.assertFalse(merge_live_identity(proof, old, 'conflict')['evidence']['current'])

    def test_live_bar_actually_leaves_the_loop_after_an_older_nonoverlapping_history_page(self):
        identity = {'providerCode':'HK.00700','currency':'HKD','timeZone':'Asia/Hong_Kong','evidence':{k:True for k in ('history','current','push','cashDividend','split')}}
        work = {'seriesId':'synthetic','epoch':'epoch','interval':'5m','nextBatch':1,'leaseUntil':int(time.time()*1000)+60000,'instrument':{'market':'HK'},'historyStart':'2026-12-01T00:00:00Z','tasks':[]}
        class Source:
            ctx = None
            def __init__(self,events): pass
            def phase(self,w): return 'open'
            def close(self): pass
            def collect(self,w,events):
                prepared={'identity':copy.deepcopy(identity),'calendar':[{'time':'2026-12-11','trade_date_type':'WHOLE'}],'semantics':'end','permission':'realtime'}
                events.put(('prepared',w['seriesId'],w['epoch'],copy.deepcopy(prepared)))
                old=copy.deepcopy(identity);old['evidence']['current']=False
                events.put(('history',w['seriesId'],w['epoch'],{'comparison':'insufficient','identity':old,'history':{'taskId':'old','page':0,'done':True,'bars':[]},'gaps':[],'expectedSlots':[]}))
                events.put(('ready',w['seriesId'],w['epoch'],{**prepared,'identity':old}))
                events.put(('push',w['seriesId'],w['epoch'],{'rows':[{'time':'2026-12-11 09:35:00','blank':False,'open':'10','high':'10','low':'10','close':'10','volumeShares':'1','receivedAt':'2026-12-12T00:00:00Z'}]}))
        class Site:
            bodies=[]
            def request(self,path,body):
                if path.endswith('/work'): return {'work':[copy.deepcopy(work)],'nextPollMs':2000}
                self.bodies.append(copy.deepcopy(body)); return {'accepted':True}
        site=Site()
        with patch('stock_kline_feed.OpenDSource',Source): stock_kline_loop(site,threading.Event(),once=True)
        self.assertTrue(any(b['bars'] for b in site.bodies))
        first_proof = next(i for i,b in enumerate(site.bodies) if b.get('identity') and b['identity']['evidence']['current'])
        self.assertTrue(all(b['status']['liveAvailable'] for b in site.bodies[first_proof:]))
    def test_hk_one_minute_partial_day_cannot_change_verified_end_rule(self):
        cal = [{'time': day, 'trade_date_type': 'WHOLE'} for day in ['2026-12-10', '2026-12-11']]
        complete = [{'time': '2026-12-10 '+t, 'blank': False} for t in ['09:30:00', '09:31:00', '12:00:00', '16:00:00']]
        partial = [{'time': '2026-12-11 '+t, 'blank': False} for t in ['09:30:00', '09:31:00', '09:32:00']]
        self.assertEqual(infer_semantics(complete, '1m', cal), 'end')
        self.assertEqual(infer_semantics(complete+partial, '1m', cal), 'end')
        self.assertEqual(infer_semantics(list(reversed(partial)), '1m', cal), 'end')

    def test_missing_volume_end_label_gap_uses_the_same_interval_as_a_valid_bar(self):
        raw = [{'time': '2026-12-11 '+t, 'blank': False, 'open': '10', 'high': '10', 'low': '10', 'close': '10', 'volumeShares': None if t == '09:55:00' else '0', 'receivedAt': '2026-12-12T00:00:00.000Z'} for t in ['09:35:00','09:40:00','09:45:00','09:50:00','09:55:00','10:00:00','10:05:00']]
        source = OpenDSource(Coalescer())
        cal = [{'time':'2026-12-11','trade_date_type':'WHOLE'}]
        source.calendar = lambda *args: cal
        prepared = {'identity':{'timeZone':'Asia/Hong_Kong','evidence':{}}, 'code':'HK.00700', 'calendar':cal, 'semantics':'end', 'current':[], 'listingDate':''}
        with patch('stock_kline_feed.query', return_value={'rows':raw, 'next':None}):
            page = list(source.history({'interval':'5m'}, {'id':'synthetic','kind':'initial','page':0,'before':'2026-12-11T16:00:00.000Z'}, prepared))[0]
        self.assertEqual(len(page['history']['bars']), 6)
        self.assertEqual(page['gaps'][0]['from'], '2026-12-11T01:50:00.000Z')
        self.assertEqual(page['gaps'][0]['to'], '2026-12-11T01:55:00.000Z')


class SourceLifecycleTests(unittest.TestCase):
    @staticmethod
    def rows(auction=False):
        return [{'time':'2026-12-11 09:3'+str(i)+':00','open':'10','high':'11','low':'9',
                 'close':'10','volumeShares':'100','blank':False,'receivedAt':'2026-12-11T10:00:00.000Z'}
                for i in range(0 if auction else 1,4)]

    def run_source(self, reconnect=False, permission='realtime', next_push=False, auction=False, incomplete=False):
        # Exercise the actual history generation, comparison, buffering and
        # transport loop. Only the OpenD and HTTP peers are synthetic.
        calendar=[{'time':'2026-12-11','trade_date_type':'WHOLE'}]
        work={'seriesId':'synthetic','instrument':{'market':'HK'},'generation':1,'epoch':'lease',
              'nextBatch':1,'leaseUntil':int(time.time()*1000)+30000,'interval':'1m',
              'historyStart':None,'tasks':[{'id':'initial','kind':'initial','page':0,
                                           'before':'2026-12-11T16:00:00.000Z'}]}
        regular=self.rows()
        raw=self.rows(auction)
        pushed=copy.deepcopy(raw)
        if incomplete:pushed[0]['volumeShares']=None
        class Source(OpenDSource):
            def phase(self,w):return 'open'
            def calendar(self,*args):return calendar
            def prepare(self,w):
                first=w['tasks'][0]['id']=='initial'
                self.connection_generation=1 if first else 2
                def push(generation):
                    self.events.put(('push',w['seriesId'],w['epoch'],{'rows':pushed,'_connection':generation,'_attempt':w['_attempt']}))
                if first:push(1)
                else:
                    self.events.put(('reset','*','',2))
                    push(1) # A delayed old-connection callback after reset.
                    if next_push:push(2)
                evidence={'cashDividend':True,'split':True,'current':False,'history':False,'push':False}
                identity={'timeZone':'Asia/Hong_Kong','providerCode':'HK.00700','evidence':evidence}
                return {'code':'HK.00700','calendar':calendar,'current':regular,'semantics':'end','listingDate':'',
                        'permission':'realtime' if first else permission,'identity':identity}
        stop=threading.Event()
        bodies=[]
        class Site:
            def request(self,path,body):
                if path.endswith('/work'):
                    return {'work':[copy.deepcopy(work)],'nextPollMs':100}
                bodies.append(copy.deepcopy(body))
                if 'history' in body:
                    if reconnect and body['history']['taskId']=='initial':
                        work['tasks']=[{**work['tasks'][0],'id':'recover','kind':'recover'}]
                    else:
                        work['tasks']=[]
                        if reconnect or incomplete:stop.set()
                if not reconnect and body['bars']:stop.set()
                return {'accepted':True}
        timer=threading.Timer(5,stop.set);timer.start()
        try:
            with patch('stock_kline_feed.OpenDSource',Source),patch('stock_kline_feed.query',return_value={'rows':raw,'next':None}):
                stock_kline_loop(Site(),stop)
        finally:timer.cancel()
        return bodies

    def test_reconnect_requires_new_permission_and_new_connection_push(self):
        for permission,push in [('unknown',False),('realtime',False),('unknown',True),('realtime',True)]:
            with self.subTest(permission=permission,push=push):
                history=[body for body in self.run_source(True,permission,push) if 'history' in body]
                self.assertEqual([b['history']['taskId'] for b in history],['initial','recover'])
                self.assertTrue(history[0]['status']['liveAvailable'])
                self.assertEqual(history[1]['identity']['evidence']['push'],push)
                self.assertEqual(history[1]['status']['permission'],permission)
                self.assertEqual(history[1]['status']['liveAvailable'],permission=='realtime' and push)

    def test_auction_in_push_is_isolated_without_freezing_valid_regular_bars(self):
        output=self.run_source(auction=True)
        history=next(b for b in output if 'history' in b)
        pushed=[bar for b in output for bar in b['bars']]
        self.assertTrue(history['status']['liveAvailable'])
        self.assertEqual(len(history['gaps']),1)
        self.assertEqual(len(pushed),3)
        self.assertEqual([b['barKey'] for b in pushed],[b['barKey'] for b in history['history']['bars']])
        self.assertEqual(pushed[0]['sourceTimeKey'],'2026-12-11 09:31:00')
        self.assertEqual(pushed[0]['barKey'],'2026-12-11T01:30:00.000Z')

    def test_an_incomplete_push_requests_recovery_even_when_ready_arrives_before_upload(self):
        output=self.run_source(incomplete=True)
        history=next(b for b in output if 'history' in b)
        self.assertEqual(history['status']['connection'],'backfilling')
        self.assertFalse(history['status']['liveAvailable'])
        self.assertFalse(any(b.get('bars') for b in output))

    def test_week_month_restart_reuses_exact_utc_range_without_a_second_lookback(self):
        source=OpenDSource(Coalescer())
        source.calendar=lambda *args:[]
        prepared={'identity':{'timeZone':'Asia/Hong_Kong','evidence':{}},'code':'HK.00700',
                  'calendar':[],'current':[],'semantics':'start','listingDate':''}
        for interval in ('week','month'):
            task={'id':'reopened','kind':'recover','page':0,'from':'2026-10-31T16:00:00.000Z','through':'2026-11-30T16:00:00.000Z'}
            with patch('stock_kline_feed.query',return_value={'rows':[],'next':None}) as query:
                event=next(source.history({'interval':interval},task,prepared))
                self.assertEqual(query.call_args.args[4:6],('2026-11-01','2026-11-30'))
                for field in ['from','through']:
                    self.assertEqual(event['history'][field],task[field])

if __name__=='__main__':unittest.main()
