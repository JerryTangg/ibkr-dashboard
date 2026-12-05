import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from common import point, futu_time
from ibkr_feed import contract_matches, session_state
from market_collector import Site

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
        i=dict(conid='1',expiry='20261113',putCall='P',strike='78',multiplier='100',underlyingSymbol='TEST')
        c=SimpleNamespace(conId=1,secType='OPT',currency='USD',lastTradeDateOrContractMonth='20261113',right='P',strike=78,multiplier='100',symbol='TEST')
        self.assertTrue(contract_matches(i,c));c.multiplier='10';self.assertFalse(contract_matches(i,c))
    def test_origin_constraints(self):
        for u in ('https://example.com','https://bad.chatgpt.site/path','http://test.chatgpt.site','https://x@y.chatgpt.site'):
            with self.assertRaises(ValueError):Site({'site_url':u,'service_token':'test'})
        Site({'site_url':'http://127.0.0.1:8787','local_preview':True})

if __name__=='__main__':unittest.main()
