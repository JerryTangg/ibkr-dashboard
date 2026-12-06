import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, MagicMock, patch
from types import SimpleNamespace
from benchmark_feed import collect_benchmarks, completed_end, source_number, sync_benchmarks


class BenchmarkTests(unittest.TestCase):
    def test_regular_close_never_uses_current_new_york_session(self):
        # Midnight UTC still belongs to the prior NY date.
        self.assertEqual(completed_end('20261205', datetime(2026, 12, 5, 0, tzinfo=timezone.utc)), '20261203')
        self.assertEqual(completed_end('20261205', datetime(2026, 12, 5, 6, tzinfo=timezone.utc)), '20261204')
        self.assertEqual(completed_end('20260102', datetime(2026, 12, 5, 6, tzinfo=timezone.utc)), '20260102')

    def test_missing_numbers_remain_null_and_never_zero(self):
        self.assertIsNone(source_number(float('nan')))
        self.assertIsNone(source_number(None))
        self.assertEqual(source_number(0), '0')
        self.assertEqual(source_number(0.8123), '0.8123')
        with self.assertRaises(ValueError):
            source_number(float('inf'))

    def test_complete_history_is_only_refreshed_when_requested(self):
        site = Mock(); site.request.return_value = {'needsUpdate': False}
        with patch('benchmark_feed.collect_benchmarks') as collect:
            self.assertIsNone(sync_benchmarks(site)); collect.assert_not_called()
        site.request.side_effect = [{'needsUpdate': True}, {'accepted': True}]
        with patch('benchmark_feed.collect_benchmarks', return_value={'synthetic': True}) as collect:
            self.assertEqual(sync_benchmarks(site), {'accepted': True})
            self.assertEqual(site.request.call_args.args, ('benchmarks', {'synthetic': True}))

    def test_raw_history_pages_and_half_day_calendar_are_preserved(self):
        context = Mock()
        frame = lambda rows: SimpleNamespace(to_dict=lambda orient: rows)
        first = frame([{'time_key': '2025-12-23 00:00:00', 'close': 100}])
        second = frame([{'time_key': '2025-12-24 00:00:00', 'close': 101}])
        context.request_trading_days.return_value = (0, [{'time': '2025-12-23', 'trade_date_type': 'WHOLE'}, {'time': '2025-12-24', 'trade_date_type': 'MORNING'}])
        context.request_history_kline.side_effect = [(0, first, b'page2'), (0, second, None), (0, first, b'page2'), (0, second, None)]
        context.get_rehab.return_value = (0, frame([{'ex_div_date': '2025-12-24', 'per_cash_div': 0.8, 'split_ratio': float('nan')}]))
        sdk = SimpleNamespace(OpenQuoteContext=Mock(return_value=context), SysConfig=Mock(), RET_OK=0,
                              KLType=SimpleNamespace(K_DAY='day'), AuType=SimpleNamespace(NONE='none'), TradeDateMarket=SimpleNamespace(US='US'))
        with patch.dict('sys.modules', {'futu': sdk}), patch('benchmark_feed.socket.create_connection', return_value=MagicMock()):
            result = collect_benchmarks({'version': 1, 'symbols': ['SPY', 'QQQ'], 'start': '20251223', 'end': '20251224'})
        self.assertEqual(result['calendar']['sessions'], ['20251223', '20251224'])
        self.assertEqual(result['series'][0]['prices'][1]['close'], '101')
        self.assertIsNone(result['series'][0]['actions'][0]['split_ratio'])
        self.assertTrue(all(call.kwargs['autype'] == 'none' and call.kwargs['extended_time'] is False for call in context.request_history_kline.call_args_list))
        context.close.assert_called_once()


if __name__ == '__main__':
    unittest.main()
