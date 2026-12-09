import threading
import unittest
from unittest.mock import Mock, patch
from watchlist_feed import collect, snapshot, provider_code


class WatchlistTest(unittest.TestCase):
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
