#!/usr/bin/env python3
"""Outbound collector for an owner-private Sites dashboard.

Credentials arrive through hidden stdin and live only in this process's memory.
Market quotes come from Futu OpenD on loopback. The collector does not open
an IBKR trading session.
"""
import argparse
import fcntl
import getpass
import json
import logging
import signal
import sys
import threading
import time
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit
from urllib.error import HTTPError
from common import empty_quote, utcnow
from futu_feed import FutuFeed


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # Never forward the service token to another origin.


class Site:
    def __init__(self, config):
        url = config['site_url'].rstrip('/')
        parsed = urlsplit(url)
        local = config.get('local_preview') is True and url == 'http://127.0.0.1:8787'
        if not local and (parsed.scheme != 'https' or not parsed.hostname or not parsed.hostname.endswith('.chatgpt.site')):
            raise ValueError('Expected owner-private Sites HTTPS origin')
        if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path:
            raise ValueError('Expected bare origin')
        self.url = url
        self.token = config.get('service_token')
        self.market_token = config.get('market_token')
        if not isinstance(self.market_token, str) or len(self.market_token) != 64 or any(c not in '0123456789abcdef' for c in self.market_token):
            raise ValueError('Missing scoped market credential')
        if not local and not self.token:
            raise ValueError('Missing service token')
        self.opener = build_opener(NoRedirect())

    def request(self, path, body=None):
        if path not in ('manifest', 'quotes', 'benchmarks', 'watchlist'):
            raise ValueError('Unsupported collector operation')
        headers = {'Content-Type': 'application/json', 'User-Agent': 'PrivatePortfolioCollector/1'}
        headers['X-Fomo-Service-Token'] = self.market_token
        if self.token:
            headers['OAI-Sites-Authorization'] = 'Bearer ' + self.token
        data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode() if body is not None else None
        req = Request(self.url + '/api/v1/market/service/' + path, data=data, headers=headers)
        with self.opener.open(req, timeout=15) as response:
            return json.loads(response.read(2 * 1024 * 1024))


def run(config, once=False):
    site = Site(config)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    from watchlist_feed import watchlist_loop
    if once:
        watchlist_loop(site, stop, once=True)
    else:
        threading.Thread(target=watchlist_loop, args=(site, stop), name='watchlist-snapshots', daemon=True).start()
        from benchmark_feed import benchmark_loop
        threading.Thread(target=benchmark_loop, args=(site, stop), name='benchmark-history', daemon=True).start()
    feed, feed_stop, manifest = None, threading.Event(), None
    next_manifest, backoff, sent = 0, 5, 0
    try:
        while not stop.is_set():
            try:
                if time.monotonic() >= next_manifest:
                    latest = site.request('manifest')
                    if manifest != latest:
                        feed_stop.set()
                        if feed and feed.thread:
                            feed.thread.join(timeout=20)
                            if feed.thread.is_alive():
                                raise RuntimeError('Previous OpenD connection is still running')
                        instruments = [i for i in latest['instruments'] if i['provider'] == 'futu'] if latest else []
                        feed_stop = threading.Event()
                        feed = FutuFeed(instruments, feed_stop) if instruments else None
                        if feed:
                            feed.start()
                        manifest = latest
                        if once and feed:
                            stop.wait(25)
                    next_manifest = time.monotonic() + 60
                if not manifest:
                    if once:
                        return
                    stop.wait(10)
                    continue
                futu_state, quotes = feed.snapshot() if feed else ({'connected': False, 'message': '本期没有需订阅的富途标的'}, [])
                # Older v1 servers require a row for every holding in their manifest.
                # A disabled placeholder keeps Futu updates compatible during rollout.
                for instrument in manifest['instruments']:
                    if instrument['provider'] == 'ibkr':
                        quotes.append({**empty_quote(instrument), 'error': 'IB Gateway 已停用'})
                batch = {'version': 1, 'snapshotId': manifest['snapshotId'], 'collectedAt': utcnow(),
                         'providers': {'futu': futu_state, 'ibkr': {'connected': False, 'message': 'IB Gateway 已停用'}},
                         'quotes': quotes}
                result = site.request('quotes', batch)
                sent += 1
                if sent == 1 or once or sent % 30 == 0:
                    print(json.dumps({'event': 'sync', 'accepted': result['accepted'], 'quotes': len(batch['quotes']),
                                      'quoted': sum(q['last'] is not None or q['bid'] is not None for q in batch['quotes']),
                                      'providers': batch['providers'], 'at': batch['collectedAt']}, ensure_ascii=False), flush=True)
                if once:
                    return
                backoff = 5
                stop.wait(10)
            except HTTPError as exc:
                print(json.dumps({'event': 'http_error', 'status': exc.code}), flush=True)
                if exc.code in (401, 403):
                    raise SystemExit('Private site or scoped market authorization expired; refresh hidden configuration')
                if exc.code == 422:
                    next_manifest = 0
                stop.wait(backoff); backoff = min(backoff * 2, 60)
            except Exception as exc:
                # Exception text may include headers/URLs; log the class only.
                print(json.dumps({'event': 'retry', 'error_type': type(exc).__name__}), flush=True)
                stop.wait(backoff); backoff = min(backoff * 2, 60)
    finally:
        feed_stop.set()
        if feed and feed.thread:
            feed.thread.join(timeout=5)


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true', help='send one batch and close the OpenD connection')
    parser.add_argument('--watchlist-only', action='store_true', help='poll only this site’s private watchlist')
    args = parser.parse_args()
    print('Ready for hidden JSON configuration on stdin', flush=True)
    raw = getpass.getpass('') if sys.stdin.isatty() else sys.stdin.readline()
    config = json.loads(raw)
    del raw
    if args.watchlist_only:
        from watchlist_feed import watchlist_loop
        stop = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stop.set())
        watchlist_loop(Site(config), stop, args.once)
        sys.exit(0)
    runtime = Path(__file__).resolve().parent.parent / 'private'
    runtime.mkdir(mode=0o700, exist_ok=True)
    lock = (runtime / 'market-collector.lock').open('a')
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit('Another market collector is already running')
    run(config, args.once)
