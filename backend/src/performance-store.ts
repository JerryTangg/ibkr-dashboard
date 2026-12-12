import {parseSource, type Row, type Snapshot} from './accounting';
import {summarizePerformance, type PerformanceSummary} from './performance';
import {bindings} from './storage/bindings';

let cached: {id: string; result: PerformanceSummary} | undefined;
let cachedOpening: {id: string; value: string} | undefined;

// Existing snapshots do not store opening NAV. Read it from the hash-verified
// first daily statement instead of inferring it from ending NAV or cash flows.
// This read-only view never republishes the account snapshot.
export async function verifiedOpeningNav(current: {id: string; data: Snapshot}): Promise<string | null> {
  if (cachedOpening?.id === current.id) return cachedOpening.value;
  try {
    const firstDate = current.data.days[0]?.date;
    if (!firstDate) throw Error('缺少期初报表');
    const {db, bucket} = bindings();
    for (const source of current.data.sources) {
      const meta = await db.prepare('SELECT name,object_key FROM sources WHERE hash=?').bind(source.hash).first<{name: string; object_key: string}>();
      const object = meta && await bucket.get(meta.object_key);
      if (!object) throw Error('期初原始报表暂不可读取');
      const parsed = await parseSource(new Uint8Array(await object.arrayBuffer()), meta!.name);
      if (parsed.hash !== source.hash) throw Error('期初原始报表校验失败');
      const first = parsed.statements.find(statement => statement.date === firstDate);
      if (!first) continue;
      const openingNav = (first.node.ChangeInNAV as Row)?.startingValue;
      if (typeof openingNav !== 'string' || !openingNav) throw Error('缺少期初净资产');
      cachedOpening = {id: current.id, value: openingNav};
      return openingNav;
    }
    throw Error('未找到期初净资产');
  } catch {return null;}
}

export async function performanceSummary(current: {id: string; data: Snapshot}) {
  if (cached?.id === current.id) return cached.result;
  const result = summarizePerformance(current.data, await verifiedOpeningNav(current));
  if (!result.issue) cached = {id: current.id, result};
  return result;
}
