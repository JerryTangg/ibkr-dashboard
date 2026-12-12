import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import type {ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import react from '@vitejs/plugin-react';
import {createServer, type Plugin} from 'vite';
import {servePreviewApi} from './api';
import {decoratePreview} from './icons';

const hostname = '127.0.0.1';
const port = 5286;
const origin = `http://${hostname}:${port}`;
const frontend = resolve(import.meta.dirname, '../../frontend');
const dependencies = resolve(frontend, '../node_modules');
const cacheDir = mkdtempSync(join(tmpdir(), 'fomo-ios-preview-'));
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; form-action 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'";

function finish(response: ServerResponse, status: number, content: string, mime = 'text/plain; charset=utf-8') {
  response.writeHead(status, {'Content-Type': mime});
  response.end(content);
}

function mountPreview(): Plugin {
  return {
    name: 'fomo-ios-synthetic-preview',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Content-Security-Policy', csp);
        if (request.headers.host !== `${hostname}:${port}` || !request.url?.startsWith('/')) {
          return finish(response, 403, 'Preview is available from its loopback origin.');
        }

        let url: URL, pathname: string;
        try {
          url = new URL(request.url, origin);
          pathname = decodeURIComponent(url.pathname);
          if (url.origin !== origin || pathname.includes('\\') || pathname.includes('\0')) throw Error('Invalid path');
        } catch {
          return finish(response, 400, 'Invalid preview URL.');
        }
        if (/^\/api(?:\/|$)/.test(pathname)) {
          void servePreviewApi(request, response, pathname, url.searchParams).catch(error => {
            const limited = error instanceof Error && error.message === 'BODY_TOO_LARGE';
            finish(response, limited ? 413 : 400,
              JSON.stringify({error: 'INVALID_PREVIEW_INPUT', message: '模拟接口请求无效。'}), 'application/json; charset=utf-8');
          });
          return;
        }

        if (pathname === '/signout-with-chatgpt') {
          return finish(response, 200, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>fomo · 模拟预览</title><body style="font:18px system-ui;text-align:center;padding:18vh 16px;color:#17233c;background:#eff3ff"><p>已离开模拟账户</p><a href="/__preview/">重新打开演示</a></body></html>', 'text/html; charset=utf-8');
        }
        const previewPath = pathname === '/__preview' || pathname === '/__preview/';
        const bridgePath = pathname === '/__preview/bridge.js';
        if (previewPath || bridgePath) {
          if (request.method !== 'GET' && request.method !== 'HEAD') return finish(response, 405, 'Method not allowed.');
          try {
            const asset = readFileSync(join(import.meta.dirname, bridgePath ? 'bridge.js' : 'index.html'), 'utf8');
            return finish(response, 200, request.method === 'HEAD' ? '' : bridgePath ? asset : decoratePreview(asset),
              bridgePath ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
          } catch {
            return finish(response, 404, 'Preview asset was not found.');
          }
        }

        const businessPage = /^\/(?:index\.html|positions\/?|more\/?|options\/?|watchlist(?:\/[^/]+\/research)?\/?|reports(?:\/[^/]+)?\/?|data\/?|cash(?:\/transactions)?\/?)?$/.test(pathname);
        const appAsset = /^\/(?:src\/|brand\/|node_modules\/|@fs\/|@id\/|@vite\/|@react-refresh$)/.test(pathname);
        if ((request.method !== 'GET' && request.method !== 'HEAD') || (!businessPage && !appAsset)) {
          return finish(response, 404, 'Preview resource was not found.');
        }
        next();
      });
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        return [{tag: 'script', attrs: {src: '/__preview/bridge.js'}, injectTo: 'head-prepend'}];
      },
    },
  };
}

const server = await createServer({
  root: frontend,
  cacheDir,
  configFile: false,
  envFile: false,
  resolve: {alias: {'@': join(frontend, 'src')}},
  plugins: [mountPreview(), react()],
  server: {
    host: hostname, port, strictPort: true, hmr: false, cors: false,
    fs: {strict: true, allow: [join(frontend, 'src'), join(frontend, 'public'), dependencies, cacheDir, join(frontend, 'index.html')]},
  },
});

process.once('exit', () => rmSync(cacheDir, {recursive: true, force: true}));
await server.listen();
console.log(`fomo iOS · synthetic preview · ${origin}/__preview/`);
