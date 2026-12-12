import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch
from common import point, futu_time
from ibkr_feed import contract_matches, quote_error, session_state
from market_collector import Site, run

class CollectorTest(unittest.TestCase):
    def test_invalid_prices(self):
        for p in (0,-1,float('nan'),float('inf'),'bad'):
            self.assertIsNone(point(p))
        self.assertEqual(point('0.0001')['price'],'0.0001')
    def test_market_timezones(self):
        self.assertEqual(futu_time('2026-10-23 16:00:00','US.TEST'),'2026-10-23T20:00:00.000Z')
        self.assertEqual(futu_time('2026-10-23 16:00:00','HK.00001'),'2026-10-23T08:00:00.000Z')
        self.assertIsNone(futu_time('', 'HK.00001'))
    def test_broker_calendar(self):
        d=SimpleNamespace(timeZoneId='US/Eastern',liquidHours='20261023:0930-20261023:1600;20261024:CLOSED')
        self.assertEqual(session_state(d,datetime(2026,10,23,14,tzinfo=timezone.utc)),'open')
        self.assertEqual(session_state(d,datetime(2026,10,24,14,tzinfo=timezone.utc)),'closed')
        self.assertEqual(session_state(d,datetime(2026,10,25,14,tzinfo=timezone.utc)),'unknown')
    def test_contract_exactness(self):
        i=dict(conid='1',assetCategory='OPT',currency='USD',expiry='20261113',putCall='P',strike='78',multiplier='100',underlyingSymbol='TEST')
        c=SimpleNamespace(conId=1,secType='OPT',currency='USD',lastTradeDateOrContractMonth='20261113',right='P',strike=78,multiplier='100',symbol='TEST')
        self.assertTrue(contract_matches(i,c));c.multiplier='10';self.assertFalse(contract_matches(i,c))
        hk={**i,'currency':'HKD','underlyingSymbol':'00001','multiplier':'200'}
        hk_contract=SimpleNamespace(**{**vars(c),'currency':'HKD','symbol':'1','multiplier':'200'})
        self.assertTrue(contract_matches(hk,hk_contract))
        hk_contract.conId=2;self.assertFalse(contract_matches(hk,hk_contract))
        stock=dict(conid='3',assetCategory='STK',currency='HKD',symbol='00001')
        stock_contract=SimpleNamespace(conId=3,secType='STK',currency='HKD',symbol='1')
        self.assertTrue(contract_matches(stock,stock_contract))
        stock_contract.currency='USD';self.assertFalse(contract_matches(stock,stock_contract))
    def test_delayed_subscription_notice_is_not_a_quote_failure(self):
        self.assertIsNone(quote_error(10167))
        self.assertIsNone(quote_error(10090))
        self.assertIn('200', quote_error(200))
        self.assertIn('10186', quote_error(10186))
    def test_origin_constraints(self):
        for u in ('https://example.com','https://bad.chatgpt.site/path','http://test.chatgpt.site','https://x@y.chatgpt.site'):
            with self.assertRaises(ValueError):Site({'site_url':u,'service_token':'test'})
        with self.assertRaises(ValueError):Site({'site_url':'http://127.0.0.1:8787','local_preview':True})
        Site({'site_url':'http://127.0.0.1:8787','local_preview':True,'market_token':'a'*64})

    def test_scoped_credential_and_redirect_rejection(self):
        from market_collector import NoRedirect
        self.assertIsNone(NoRedirect().redirect_request(None, None, 302, '', {}, 'https://other.test'))
        site = Site({'site_url':'http://127.0.0.1:8787','local_preview':True,'market_token':'a'*64})
        for path in ('status', '../data', '/export', 'access/setup'):
            with self.assertRaises(ValueError):site.request(path)
        class Opener:
            def open(self, request, timeout):
                self.request = request
                raise RuntimeError('stop before network')
        site.opener = Opener()
        with self.assertRaises(RuntimeError):site.request('manifest')
        self.assertEqual(site.opener.request.get_header('X-fomo-service-token'), 'a'*64)

    def test_host_authority_is_shared_and_retried_bodies_keep_their_original_lease(self):
        import copy
        import json
        import time
        import uuid
        site = Site({'site_url':'http://127.0.0.1:5236','local_preview':True,'market_token':'a'*64,
                     'collector_host':'mac','collector_token':'1'*64})
        calls = []
        def transport(path, body=None):
            calls.append((path,copy.deepcopy(body)))
            if path == 'collector/work':
                return {'authority':{'hostId':'mac','generation':1,'collectorId':site.collector_id,'targetOrigin':site.url,'leaseId':str(uuid.uuid4())},
                        'leaseUntil':int(time.time()*1000)+12000}
            return {'work':[]}
        with patch.object(site, '_request', side_effect=transport):
            site.request('stock-kline/work', {'collectorId':site.collector_id})
            body = {'revision':1,'quotes':[]}
            site.request('watchlist', body)
            old = copy.deepcopy(body)
            self.assertEqual(len([c for c in calls if c[0]=='collector/work']),1)
            site.authority_until=0
            site.request('stock-kline/work', {'collectorId':site.collector_id})
            site.request('watchlist', body)
            self.assertEqual(body,old)
            self.assertNotEqual(site.authority['leaseId'],body['authority']['leaseId'])
        with self.assertRaises(ValueError):Site({'site_url':'http://192.168.1.1:5236','local_preview':True,'market_token':'a'*64})

    def test_holdings_only_keeps_original_duties_without_migrated_loops(self):
        site = Mock()
        site.request.side_effect = [{'snapshotId':'example','instruments':[]},{'accepted':True}]
        with patch('market_collector.Site',return_value=site),patch('market_collector.signal.signal'),patch('watchlist_feed.watchlist_loop') as snapshots,patch('builtins.print'):
            run({},once=True,holdings_only=True)
        snapshots.assert_not_called()
        self.assertEqual([c.args[0] for c in site.request.call_args_list],['manifest','quotes'])

    def test_only_opend_runs_even_when_an_older_manifest_requests_gateway(self):
        futu = {'conid': '1', 'provider': 'futu'}
        gateway = {'conid': '2', 'provider': 'ibkr'}
        site = Mock()
        site.request.side_effect = [{'items': [], 'revision': 0}, {'snapshotId': 'example', 'instruments': [futu, gateway]}, {'accepted': True}]
        with patch('market_collector.Site', return_value=site), patch('market_collector.FutuFeed') as feed, \
             patch('market_collector.signal.signal'), patch('threading.Event.wait'), patch('builtins.print'):
            feed.return_value.snapshot.return_value = ({'connected': True, 'message': 'ok'}, [])
            run({'ibkr_port': 'unused'}, once=True)
        self.assertEqual(feed.call_args.args[0], [futu])
        feed.return_value.start.assert_called_once()
        batch = site.request.call_args.args[1]
        self.assertFalse(batch['providers']['ibkr']['connected'])
        self.assertEqual(batch['quotes'][0]['conid'], '2')
        self.assertIsNone(batch['quotes'][0]['last'])
        self.assertIn('已停用', batch['quotes'][0]['error'])

    def test_report_only_manifest_sends_empty_heartbeat_without_broker_connections(self):
        site = Mock()
        site.request.side_effect = [{'items': [], 'revision': 0}, {'snapshotId': 'example', 'instruments': []}, {'accepted': True}]
        with patch('market_collector.Site', return_value=site), patch('market_collector.FutuFeed') as feed, \
             patch('market_collector.signal.signal'), patch('builtins.print'):
            run({}, once=True)
        feed.assert_not_called()
        batch = site.request.call_args.args[1]
        self.assertEqual(batch['quotes'], [])
        self.assertTrue(all(not state['connected'] for state in batch['providers'].values()))

if __name__=='__main__':unittest.main()
