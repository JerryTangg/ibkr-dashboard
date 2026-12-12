import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {act, createElement} from 'react';
import {reactSurface} from './fixtures/react-surface';
import {deferredModule} from '../frontend/src/modules/shared/lazy-module';

test('nested import can be retried locally and stays recovered when the route is remounted', async t => {
  const ui = reactSurface();
  t.after(ui.dispose);
  let imports = 0;
  const Child = deferredModule(async () => {
    if (++imports===1) throw Error('synthetic import failure');
    return {default: () => createElement('p',{},'chart loaded')};
  }, '图表');
  const Page = deferredModule(async () => ({default: () => createElement('div',{},'workspace ',createElement(Child))}), '投研');
  await ui.render(createElement(Page));
  assert.match(ui.text(),/workspace 图表加载失败/);
  await ui.click('重试加载');
  assert.equal(ui.text(),'workspace chart loaded');
  await ui.render(null);
  await ui.render(createElement(Page));
  assert.equal(ui.text(),'workspace chart loaded');
  assert.equal(imports,2);assert.equal(ui.failures.length,1);
});

test('deep-link scroll waits for the page chunk and is cancelled if that page unmounts before the frame',async t=>{
  const ui = reactSurface();
  t.after(ui.dispose);
  const ready = Promise.withResolvers<void>();
  const Page = deferredModule(async () => {
    await ready.promise;
    return {default: () => createElement('div',{id:'cash'},'balances')};
  }, '持仓');
  const page = createElement(Page,{scrollTarget:'cash'});
  await ui.render(page);
  ui.frame();assert.deepEqual(ui.scrolls,[]);
  await act(async () => {ready.resolve();});
  ui.frame();assert.deepEqual(ui.scrolls,['cash']);
  await ui.render(null);
  await ui.render(page);
  await ui.render(null);
  ui.frame();assert.deepEqual(ui.scrolls,['cash']);
});

test('locked entry has no business pages, unlocked routes load separately and no frontend chunk imports backend runtime',async()=>{
  await promisify(execFile)(process.execPath,['--import','tsx','scripts/measure-frontend.ts','--output','private/architecture-upgrade/loading-test.json']);
  const result=JSON.parse(await readFile('private/architecture-upgrade/loading-test.json','utf8'));
  assert.ok(!result.locked.modules.some((file:string)=>/dashboard\.tsx|modules\/(overview|positions|options|reports|watchlist|research|stock-kline)\//.test(file)));
  assert.ok(result.positions.modules.some((file:string)=>file.endsWith('positions/page-view.tsx')));
  assert.ok(!result.positions.modules.some((file:string)=>file.endsWith('reports/page-view.tsx')));
  assert.ok(result.locked.jsGzip<result.positions.jsGzip);assert.equal(result.backendModules.length,0);
});
