import threading
import unittest
from unittest.mock import Mock, patch
from watchlist_feed import collect, snapshot, provider_code, snapshot_failure


class WatchlistTest(unittest.TestCase):
    def test_snapshot_failure_classification_and_cooldown_basis(self):
        self.assertEqual(snapshot_failure('Request frequency too high. Retry after 45 seconds'), ('unavailable','RATE_LIMITED',45,'provider'))
        self.assertEqual(snapshot_failure('调用频率过高'), ('unavailable','RATE_LIMITED',60,'conservative'))
        self.assertEqual(snapshot_failure('历史配额已耗尽'), ('unavailable','RATE_LIMITED',300,'conservative'))
        self.assertEqual(snapshot_failure('暂无行情权限'), ('denied','NO_PERMISSION',None,None))
        self.assertEqual(snapshot_failure('connection failed'), ('unavailable','DISCONNECTED',None,None))

    def test_mock_futu_rate_limit_stops_other_source_requests_and_reports_shared_cooldown(self):
        import types
        stocks=[dict(id='SH:600519',code='600519',market='CN',venue='SH',currency='CNY'),dict(id='SZ:000001',code='000001',market='CN',venue='SZ',currency='CNY')]
        site=Mock();site.request.side_effect=[{'revision':1,'usageConfirmed':True,'items':stocks},{},{}]
        context=Mock();context.get_user_info.return_value=(0,{});context.get_global_state.return_value=(0,{})
        context.get_market_snapshot.return_value=(-1,'请求频率过高，请等待 90 秒')
        module=types.ModuleType('futu');module.OpenQuoteContext=Mock(return_value=context);module.UserInfoField=types.SimpleNamespace(QOTRIGHT='QOTRIGHT')
        stop=Mock();stop.is_set.return_value=False;stop.wait.return_value=False
        with patch.dict('sys.modules',{'futu':module}),patch('watchlist_feed.socket.create_connection'):
            collect(site,stop)
        self.assertEqual(context.get_market_snapshot.call_count,1)
        for call in site.request.call_args_list[1:]:
            row=call.args[1]['quotes'][0]
            self.assertEqual(row['errorCode'],'RATE_LIMITED');self.assertEqual(row['retryAfterSeconds'],90)
            self.assertEqual(row['retryAfterBasis'],'provider');self.assertEqual(row['retryAfterScope'],'source')
        context.close.assert_called_once()
    def test_market_times_quantities_and_missing_fields(self):
        for venue, market, currency, utc in [('HK','HK','HKD','07:00'), ('SH','CN','CNY','07:00'), ('SZ','CN','CNY','07:00'), ('NASDAQ','US','USD','20:00')]:
            stock = dict(id=venue+':123', market=market, currency=currency, venue=venue, code='123')
            row = dict(code=provider_code(stock), update_time='2026-12-04 15:00:00', last_price=15.1, prev_close_price=0, volume=0, turnover=None)
            quote = snapshot(stock, row)
            self.assertEqual(quote['at'],'2026-12-04T'+utc+':00.000Z')
            self.assertEqual(quote['last'],'15.1')
            self.assertEqual(quote['volume'],'0')
            self.assertIsNone(quote['previous'])
            self.assertIsNone(quote['turnover'])
            self.assertIsNone(snapshot(stock,dict(row,volume=2,turnover=0))['turnover'])
            self.assertEqual(snapshot(stock,dict(row,turnover=0))['turnover'],'0')
            self.assertEqual(snapshot(stock,dict(row,last_price=float('nan')))['status'],'unavailable')
            self.assertEqual(snapshot(stock,{},'denied')['status'],'denied')
        self.assertIsNone(provider_code(dict(market='CN', venue='BJ', code='920002')))

    def test_offline_gateway_and_unsupported_venue_return_explicit_states(self):
        plan = {'revision': 8, 'items': [
            dict(id='NASDAQ:AAPL', code='AAPL', market='US', venue='NASDAQ', currency='USD'),
            dict(id='BJ:920002', code='920002', market='CN', venue='BJ', currency='CNY')]}
        site = Mock()
        site.request.side_effect = [plan, {}, {}]
        with patch('watchlist_feed.socket.create_connection', side_effect=ConnectionRefusedError):
            collect(site, threading.Event())
        for call in site.request.call_args_list[1:]:
            self.assertEqual(call.args[1]['revision'], 8)
            self.assertEqual(call.args[1]['quotes'][0]['status'], 'unavailable')


    def test_cn_usage_gate_never_contacts_source_and_single_query_demand_is_preserved(self):
        stock = dict(id='SH:600519',code='600519',market='CN',venue='SH',currency='CNY',demandId='synthetic-demand')
        site=Mock();site.request.side_effect=[{'revision':1,'usageConfirmed':False,'items':[stock]},{}]
        with patch('watchlist_feed.socket.create_connection') as connection:
            collect(site,threading.Event())
        connection.assert_not_called()
        row=site.request.call_args.args[1]['quotes'][0]
        self.assertEqual(row['errorCode'],'LICENSE_UNCONFIRMED')
        self.assertEqual(row['demandId'],'synthetic-demand')
        self.assertEqual(row['source'],'futu-opend')
        self.assertNotIn('last',row)

    def test_snapshot_reports_source_units_and_separate_quality_and_market_phase(self):
        stock=dict(id='SZ:000001',code='000001',market='CN',venue='SZ',currency='CNY')
        row=dict(code='SZ.000001',update_time='2026-12-11 11:30:00',last_price='12.34',prev_close_price='12',volume='1000',turnover='12340')
        quote=snapshot(stock,row,quality='unverified',phase='lunch')
        self.assertEqual(quote['sourceAt'],quote['at'])
        self.assertEqual(quote['timeBasis'],'exchange')
        self.assertEqual(quote['timezone'],'Asia/Shanghai')
        self.assertEqual(quote['volumeUnit'],'shares')
        self.assertEqual(quote['marketPhase'],'lunch')
        self.assertEqual(quote['quality'],'unverified')
        self.assertEqual(quote['priceKind'],'last')


    def test_expired_machine_credential_stops_the_shared_collector(self):
        from urllib.error import HTTPError
        from watchlist_feed import watchlist_loop
        stop=threading.Event();site=Mock()
        site.request.side_effect=HTTPError('http://127.0.0.1',403,'synthetic',{},None)
        with patch('builtins.print'):
            watchlist_loop(site,stop,once=True)
        self.assertTrue(stop.is_set())
