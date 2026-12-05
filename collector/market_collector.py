#!/usr/bin/env python3
"""Outbound collector for an owner-private Sites dashboard.

Credentials arrive through hidden stdin and live only in this process's memory.
The two gateways are contacted exclusively on loopback; there is no inbound web
server, trade context, regulatory snapshot, or subscription purchase operation.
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
from common import utcnow
from futu_feed import FutuFeed
from ibkr_feed import IBKRFeed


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
        if not local and not self.token:
            raise ValueError('Missing service token')
        self.opener = build_opener(NoRedirect())

    def request(self, path, body=None):
        headers = {'Content-Type': 'application/json', 'User-Agent': 'PrivatePortfolioCollector/1'}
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
    feeds, feed_stop, manifest = [], threading.Event(), None
    next_manifest, backoff, sent = 0, 5, 0
    try:
        while not stop.is_set():
            try:
                if time.monotonic() >= next_manifest:
                    latest = site.request('manifest')
                    if not latest or not latest.get('instruments'):
                        raise ValueError('No imported positions')
                    if manifest != latest:
                        feed_stop.set()
                        for f in feeds:
                            if f.thread:
                                f.thread.join(timeout=20)
                        if any(f.thread and f.thread.is_alive() for f in feeds):
                            raise RuntimeError('Old broker connection did not stop; refusing duplicate clients')
                        manifest, feed_stop = latest, threading.Event()
                        feeds = [FutuFeed([i for i in latest['instruments'] if i['provider'] == 'futu'], feed_stop),
                                 IBKRFeed([i for i in latest['instruments'] if i['provider'] == 'ibkr'], feed_stop, int(config.get('ibkr_port', 4001)))]
                        for f in feeds:
                            f.start()
                        if once:
                            stop.wait(25)
                    next_manifest = time.monotonic() + 60
                snapshots = [f.snapshot() for f in feeds]
                batch = {'version': 1, 'snapshotId': manifest['snapshotId'], 'collectedAt': utcnow(),
                         'providers': dict(zip(('futu', 'ibkr'), (s[0] for s in snapshots))),
                         'quotes': [q for s in snapshots for q in s[1]]}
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
                    raise SystemExit('Private site authorization expired; refresh via Sites connector')
                if exc.code == 422:
                    next_manifest = 0
                stop.wait(backoff); backoff = min(backoff * 2, 60)
            except Exception as exc:
                # Exception text may include headers/URLs; log the class only.
                print(json.dumps({'event': 'retry', 'error_type': type(exc).__name__}), flush=True)
                stop.wait(backoff); backoff = min(backoff * 2, 60)
    finally:
        feed_stop.set()
        for f in feeds:
            if f.thread:
                f.thread.join(timeout=5)


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true', help='one real batch, then close both feeds')
    args = parser.parse_args()
    print('Ready for hidden JSON configuration on stdin', flush=True)
    raw = getpass.getpass('') if sys.stdin.isatty() else sys.stdin.readline()
    config = json.loads(raw)
    del raw
    runtime = Path(__file__).resolve().parent.parent / 'private'
    runtime.mkdir(mode=0o700, exist_ok=True)
    lock = (runtime / 'market-collector.lock').open('a')
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit('Another market collector is already running')
    run(config, args.once)
