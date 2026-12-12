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
import hashlib
import os
import stat
import uuid
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit
from urllib.error import HTTPError
from common import empty_quote, utcnow, runtime_directory
from futu_feed import FutuFeed


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # Never forward the service token to another origin.


class Site:
    def __init__(self, config):
        url = config['site_url'].rstrip('/')
        parsed = urlsplit(url)
        local = config.get('local_preview') is True and parsed.scheme == 'http' and parsed.hostname == '127.0.0.1' and bool(parsed.port)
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
        self.collector_host = config.get('collector_host')
        self.collector_token = config.get('collector_token')
        self.collector_id = 'collector-' + uuid.uuid4().hex
        self.authority, self.authority_until = None, 0
        self.authority_lock = threading.RLock()
        if self.collector_host is not None or self.collector_token is not None:
            import re
            if not isinstance(self.collector_host, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', self.collector_host) or not isinstance(self.collector_token, str) or not re.fullmatch(r'[a-f0-9]{64}', self.collector_token):
                raise ValueError('Invalid collector host credential')
        self.opener = build_opener(NoRedirect())

    def lease(self):
        if not self.collector_host:
            return None  # Legacy servers remain available until host fencing is configured.
        with self.authority_lock:
            if self.authority_until - time.time() * 1000 > 4000:
                return self.authority
            result = self._request('collector/work', {'collectorId': self.collector_id})
            self.authority, self.authority_until = result['authority'], result['leaseUntil']
            return self.authority

    def request(self, path, body=None):
        if path in ('watchlist', 'stock-kline/work', 'stock-kline/ingest') and not (body is not None and 'authority' in body and path != 'stock-kline/work'):
            authority = self.lease()
            if body is not None and authority is not None:
                # Preserve the exact authority in retried batches. An expired
                # lease must not make an earlier in-flight body writable again.
                body.setdefault('authority', dict(authority))
        return self._request(path, body)

    def _request(self, path, body=None):
        if path not in ('manifest', 'quotes', 'benchmarks', 'watchlist', 'stock-kline/work', 'stock-kline/ingest', 'collector/work'):
            raise ValueError('Unsupported collector operation')
        headers = {'Content-Type': 'application/json', 'User-Agent': 'PrivatePortfolioCollector/1'}
        headers['X-Fomo-Service-Token'] = self.market_token
        if self.collector_host:
            headers['X-Fomo-Collector-Host'] = self.collector_host
            headers['X-Fomo-Collector-Token'] = self.collector_token
            if self.authority is not None:
                headers['X-Fomo-Collector-Authority'] = json.dumps(self.authority, separators=(',', ':'))
        if self.token:
            headers['OAI-Sites-Authorization'] = 'Bearer ' + self.token
        data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode() if body is not None else None
        req = Request(self.url + '/api/v1/market/service/' + path, data=data, headers=headers)
        with self.opener.open(req, timeout=15) as response:
            return json.loads(response.read(2 * 1024 * 1024))


def run(config, once=False, holdings_only=False):
    site = Site(config)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    from watchlist_feed import watchlist_loop
    if once and not holdings_only:
        watchlist_loop(site, stop, once=True)
    elif not once:
        from stock_kline_feed import stock_kline_loop
        if not holdings_only:
            threading.Thread(target=stock_kline_loop, args=(site, stop), name='stock-kline', daemon=True).start()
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
    roles = parser.add_mutually_exclusive_group()
    roles.add_argument('--watchlist-only', action='store_true', help='poll this site’s watchlist and on-demand stock charts')
    roles.add_argument('--holdings-only', action='store_true', help='retain holdings and benchmarks without migrated watchlist/chart duties')
    parser.add_argument('--config', type=Path, help='owner-readable JSON configuration file for a managed service')
    args = parser.parse_args()
    if args.config:
        info = args.config.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
            raise SystemExit('Configuration must be a regular file owned by this user with mode 0600 or 0400')
        raw = args.config.read_text()
    else:
        print('Ready for hidden JSON configuration on stdin', flush=True)
        raw = getpass.getpass('') if sys.stdin.isatty() else sys.stdin.read()
    config = json.loads(raw)
    del raw
    runtime = runtime_directory()
    selected_site = Site(config)
    role = 'holdings' if args.holdings_only else 'watchlist' if args.watchlist_only else 'all'
    destination = hashlib.sha256((selected_site.url + ':' + (selected_site.collector_host or 'legacy') + ':' + role).encode()).hexdigest()[:16]
    lock = (runtime / ('market-collector-' + destination + '.lock')).open('a')
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit('Another market collector for this destination is already running')
    if args.watchlist_only:
        from watchlist_feed import watchlist_loop
        from stock_kline_feed import stock_kline_loop
        stop = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stop.set())
        site = Site(config)
        if args.once:
            stock_kline_loop(site, stop, once=True)
        else:
            threading.Thread(target=stock_kline_loop, args=(site, stop), name='stock-kline', daemon=True).start()
        watchlist_loop(site, stop, args.once)
        sys.exit(0)
    run(config, args.once, args.holdings_only)
