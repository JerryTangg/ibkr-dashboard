import test from 'node:test';
import assert from 'node:assert/strict';
import type {DetailData, OptionsData} from '../backend/src/ledger-view-types';
import {createReserveFixture} from './fixtures/put-reserve';

test('published pages and full reads agree on reserves, missing source metadata, empty and stale snapshots', async () => {
  const {mf,db,bucket,get,activate} = await createReserveFixture();
  try {
    for (const id of ['ready','review','empty'] as const) {
      await activate(id);
      const response = await get('data?view=options&snapshot=' + id);
      assert.equal(response.status,200);
      const view = await response.json() as OptionsData;
      const full = await (await get('data')).json() as OptionsData;
      assert.deepEqual(view.optionsSummary,full.optionsSummary);
      const cash = view.optionsSummary.cash;
      assert.equal(cash.reserveRows?.length,id === 'empty' ? 0 : 2);
      if (id === 'ready') {
        assert.equal(cash.remaining,'8699');
        assert.deepEqual(cash.currencyComparison,{
          rows:[
            {currency:'HKD',settled:'1000',putReserve:'4000',difference:'-3000',issue:null},
            {currency:'USD',settled:'10074',putReserve:'1000',difference:'9074',issue:null},
          ],issue:null,
        });
        assert.deepEqual(cash.reserveRows?.map(r => [r.conid,r.nativeAmount,r.usdAmount]),[['101','1000','1000'],['102','4000','500']]);
        const detail = await (await get('data?view=detail&snapshot=ready&conid=102')).json() as DetailData;
        assert.equal(detail.option?.conid,'102'); assert.equal(detail.trades[0].tradeID,'12');
      } else if (id === 'review') {
        assert.equal(cash.putReserve,null); assert.equal(cash.remaining,null);
        assert.equal(cash.reserveRows?.[0].usdAmount,'1000');
        assert.match(cash.reserveRows![1].issue!,/缺少合约交割资料/);
        assert.equal(cash.currencyComparison?.rows.find(row => row.currency === 'HKD')?.difference,null);
        assert.equal(cash.currencyComparison?.rows.find(row => row.currency === 'USD')?.difference,'9074');
        assert.equal((await get('data?view=detail&snapshot=ready&conid=102')).status,409);
      } else {
        assert.equal(cash.putReserve,'0'); assert.deepEqual(cash.reserveRows,[]);
        assert.deepEqual(cash.currencyComparison,{rows:[],issue:null});
      }
    }
    await activate('twin');
    const twins = await (await get('data?view=options&snapshot=twin')).json() as OptionsData;
    assert.deepEqual(twins.optionsSummary.cash.reserveRows?.map(r => [r.expiry,r.conid]),[['20261218','101'],['20261218','102']]);
    for (const [conid,currency] of [['101','USD'],['102','HKD']]) {
      const detail = await (await get('data?view=detail&snapshot=twin&conid=' + conid)).json() as DetailData;
      assert.equal(detail.option?.underlyingSymbol,'TEST'); assert.equal(detail.option?.currency,currency);
    }
    // A complete v2 view retains its verified input even after the legacy source becomes unreadable.
    await activate('review');
    const hashes = await db.prepare("SELECT source_hashes FROM snapshots WHERE id='review'").first<string>('source_hashes');
    const key = 'sources/' + JSON.parse(hashes!)[0] + '.xml';
    await bucket.delete(key);
    const saved = await (await get('data?view=options&snapshot=review')).json() as OptionsData;
    assert.equal(saved.optionsSummary.cash.reserveRows?.length,2);
    const incomplete = await (await get('data')).json() as OptionsData;
    assert.equal(incomplete.optionsSummary.cash.reserveRows,null);
    assert.equal(incomplete.optionsSummary.cash.putReserve,null);
    assert.equal(incomplete.optionsSummary.cash.currencyComparison,null);
    assert.match(incomplete.optionsSummary.cash.issue!,/原始报表暂不可读取/);
    await db.prepare("UPDATE snapshots SET view_key=NULL,view_hash=NULL WHERE id='review'").run();
    assert.ok((await get('data?view=options&snapshot=review')).status >= 400);
  } finally {await mf.dispose();}
});
