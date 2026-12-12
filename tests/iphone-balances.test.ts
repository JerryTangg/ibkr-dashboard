import assert from 'node:assert/strict';
import {test} from 'node:test';
import {leadingStocks, navShare, usd} from '../frontend/src/modules/iphone/balances';
import {overview} from '../ios/Preview/ledger';

test('phone balances retain decimal cents and distinguish missing amounts from zero',()=>{
  assert.equal(usd('9007199254740993.27'),'$9,007,199,254,740,993.27');
  assert.equal(usd('0'),'$0.00');
  assert.equal(usd('1250.075',true),'+$1,250.08');
  assert.equal(usd('-1250.075',true),'−$1,250.08');
  for(const value of [null,undefined,'',' ','invalid','NaN','Infinity']) assert.equal(usd(value),'—');
});

test('signed NAV percentages distinguish accruals from zero and missing values',()=>{
  assert.equal(navShare(null),'—');
  assert.equal(navShare('0'),'0.0%');
  assert.equal(navShare('0.0155'),'<0.1%');
  assert.equal(navShare('-0.0155'),'>−0.1%');
  assert.equal(navShare('-0.10'),'−0.1%');
});

test('leaders use stock base value and matching cost-basis P&L, never the local amount of a foreign stock',()=>{
  const {latest,averageCosts}=overview;
  assert.deepEqual(leadingStocks(overview).map(row=>row.position.symbol),['AAPL','MSFT']);
  const foreign=latest.positions.find(row=>row.currency==='HKD')!;
  const data={...overview,latest:{...latest,positions:[foreign,...latest.positions.filter(row=>row.assetCategory==='OPT')]}};
  const leaders=leadingStocks(data);
  assert.equal(leaders.length,1);
  assert.equal(usd(leaders[0].position.baseValue),'$21,135.36');
  assert.equal(usd(leaders[0].profit,true),'+$2,232.32');
  assert.equal(leadingStocks({...data,averageCosts:{...averageCosts,asOf:'20261210'}})[0].profit,null);
  assert.equal(leadingStocks({...data,averageCosts:{...averageCosts,byConid:{}}})[0].profit,null);
});
