#!/usr/bin/env python3
"""Exercise the Linux unit's process environment and CLI on synthetic loopback.

This runs on macOS too. It does not claim to run systemd or log in to OpenD.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import os
import subprocess
import sys
import time
import uuid

root=Path(__file__).resolve().parents[1]
unit=(root/'collector/systemd/fomo-quotes.service').read_text()
assert 'StateDirectory=fomo-quotes' in unit
assert 'StandardInput=file:/etc/fomo/collector.json' in unit
assert 'LoadCredential=' not in unit and 'ReadWritePaths=' not in unit
entries=dict(line.removeprefix('Environment=').split('=',1) for line in unit.splitlines() if line.startswith('Environment='))
calls=[]
failures=[]
market='a'*64
host_token='1'*64
lease_id=str(uuid.uuid4())

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_):pass
    def do_GET(self):self.handle_request(None)
    def do_POST(self):
        size=int(self.headers.get('Content-Length','0'))
        self.handle_request(json.loads(self.rfile.read(size)))
    def handle_request(self,body):
        if (self.headers.get('X-Fomo-Service-Token')!=market or
            self.headers.get('X-Fomo-Collector-Host')!='synthetic-service' or
            self.headers.get('X-Fomo-Collector-Token')!=host_token):
            failures.append('credential-headers');self.send_error(403);return
        calls.append(self.path)
        if self.path=='/api/v1/market/service/collector/work':
            self.server.authority={'hostId':'synthetic-service','generation':1,'collectorId':body['collectorId'],
                                   'targetOrigin':self.server.origin,'leaseId':lease_id}
            result={'authority':self.server.authority,'leaseUntil':int(time.time()*1000)+12000}
        elif self.path=='/api/v1/market/service/stock-kline/work':
            if body.get('authority')!=self.server.authority:failures.append('kline-authority')
            result={'work':[],'nextPollMs':15000}
        elif self.path=='/api/v1/market/service/watchlist':
            if json.loads(self.headers.get('X-Fomo-Collector-Authority','null'))!=self.server.authority:failures.append('watchlist-authority')
            result={'revision':0,'usageConfirmed':False,'items':[]}
        else:
            failures.append('unexpected-route');self.send_error(404);return
        data=json.dumps(result).encode()
        self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)

with TemporaryDirectory(prefix='fomo-service-') as directory:
    child_env=dict(os.environ)
    for key,value in entries.items():child_env[key]=value.replace('/var/lib/fomo-quotes',directory)
    imported=subprocess.run([sys.executable,'-c','from common import runtime_directory; import futu; assert futu.__version__ == "10.11.7108"; assert runtime_directory().is_dir()'],
                            cwd=root/'collector',env=child_env,capture_output=True,text=True,timeout=20)
    if imported.returncode:raise RuntimeError('Clean SDK import failed: '+imported.stderr)
    assert Path(directory,'.com.futunn.FutuOpenD','Log').is_dir()
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    server.origin='http://127.0.0.1:'+str(server.server_port)
    thread=Thread(target=server.serve_forever,daemon=True);thread.start()
    try:
        config=Path(directory,'collector.json')
        config.write_text(json.dumps({'site_url':server.origin,'local_preview':True,'market_token':market,
                                      'collector_host':'synthetic-service','collector_token':host_token},indent=2))
        config.chmod(0o600)
        with config.open() as stdin:
            launched=subprocess.run([sys.executable,'collector/market_collector.py','--watchlist-only','--once'],cwd=root,env=child_env,
                                    stdin=stdin,capture_output=True,text=True,timeout=25)
        assert launched.returncode==0,'Synthetic collector startup failed: '+launched.stderr
        assert not failures,failures
        assert set(calls)=={'/api/v1/market/service/collector/work','/api/v1/market/service/stock-kline/work','/api/v1/market/service/watchlist'},calls
        assert Path(directory,'runtime').is_dir()
        assert market not in launched.stdout+launched.stderr and host_token not in launched.stdout+launched.stderr
    finally:
        server.shutdown();server.server_close();thread.join(timeout=2)
print(json.dumps({'sdkImport':'pass','serviceEnvironment':'pass','multilineStdinStartup':'pass','syntheticLeaseAndWork':'pass','actualLinuxSystemd':'not-run','realOpenD':'not-contacted'}))
