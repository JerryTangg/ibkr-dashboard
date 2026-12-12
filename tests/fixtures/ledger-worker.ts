import assert from 'node:assert/strict';
import {createKlineFixture} from './stock-kline';

export async function createLedgerFixture(options:Parameters<typeof createKlineFixture>[0]={}) {
  const f = await createKlineFixture(options), bucket = await f.mf.getR2Bucket('BUCKET');
  async function importXml(text: string) {
    const hash = f.sha(text);
    await bucket.put(`sources/${hash}.xml`, text);
    await f.db.prepare('INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?)').bind(hash, 'synthetic.xml', text.length, `sources/${hash}.xml`, 'now').run();
    const response = await f.call('imports', 'POST', {hashes: [hash]}, {...f.headers, 'Idempotency-Key': crypto.randomUUID()});
    assert.equal(response.status, 202);
    const {id} = await response.json() as {id: string};
    for (let i = 0; i < 400; i++) {
      const row = (await f.db.prepare('SELECT * FROM jobs WHERE id=?').bind(id).first())!;
      if (['published', 'quarantined', 'failed'].includes(row.status as string)) return row;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw Error('Synthetic import did not finish');
  }
  const active = () => f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<string>('value');
  return {...f, bucket, importXml, active};
}
