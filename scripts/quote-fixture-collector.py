#!/usr/bin/env python3
"""Synthetic loopback-only protocol driver; never opens a broker session.

The local acceptance runner keeps two of these processes alive to represent
independent hosts. Credentials are synthetic and supplied over stdin.
"""
import json
import sys
from pathlib import Path
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'collector'))
from market_collector import Site

config = json.loads(sys.stdin.readline())
if config.get('local_preview') is not True or not config.get('site_url', '').startswith('http://127.0.0.1:'):
    raise SystemExit('Synthetic driver requires an explicit loopback target')
site = Site(config)
print(json.dumps({'ready': True, 'collectorId': site.collector_id}), flush=True)
for raw in sys.stdin:
    try:
        command = json.loads(raw)
        body = command.get('body')
        if isinstance(body, dict) and body.get('collectorId') == '$instance':
            body['collectorId'] = site.collector_id
        result = ({'authority': site.lease(), 'leaseUntil': site.authority_until}
                  if command['path'] == '$lease' else site.request(command['path'], body))
        print(json.dumps({'ok': True, 'result': result}, ensure_ascii=False), flush=True)
    except HTTPError as error:
        try:
            payload = json.loads(error.read(8192))
        except Exception:
            payload = {}
        print(json.dumps({'ok': False, 'status': error.code, 'code': payload.get('error')}), flush=True)
    except Exception as error:
        print(json.dumps({'ok': False, 'errorType': type(error).__name__}), flush=True)
