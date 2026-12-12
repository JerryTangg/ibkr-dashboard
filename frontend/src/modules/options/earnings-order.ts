import type {ContractEarnings, OptionEarningsResponse} from '@backend/option-earnings/types';

const at=(value:string)=>Number.isFinite(Date.parse(value))?Date.parse(value):-Infinity;
export function acceptsEarnings(previous:ContractEarnings|undefined, incoming:ContractEarnings, previousEvaluation='', evaluatedAt='') {
  if(!previous)return true;
  if(previous.schedule.issuer!==incoming.schedule.issuer)return false;
  const old=previous.schedule.sourceRevision,next=incoming.schedule.sourceRevision;
  if(old!==undefined||next!==undefined) {
    if(next===undefined||!Number.isSafeInteger(next)||next<1)return false;
    if(old===undefined)return true;
    return next>old||next===old&&at(evaluatedAt)>=at(previousEvaluation);
  }
  const before=at(previous.schedule.attemptedAt),after=at(incoming.schedule.attemptedAt);
  return after>before||after!==-Infinity&&after===before&&at(evaluatedAt)>=at(previousEvaluation);
}

// One unlocked dashboard shows one snapshot at a time. Order before fan-out:
// a newly opened drawer must not accept a response the list already rejected.
export function createEarningsChannel() {
  let snapshot: string | undefined;
  const latest = new Map<string, {item: ContractEarnings; evaluatedAt: string}>();
  const listeners = new Set<(items: ContractEarnings[]) => void>();
  function clear() {
    snapshot = undefined;
    latest.clear();
    listeners.clear();
  }
  function subscribe(id: string, receive: (items: ContractEarnings[]) => void) {
    if (snapshot !== id) {clear(); snapshot = id;}
    listeners.add(receive);
    receive(Array.from(latest.values(), value => value.item));
    return () => {listeners.delete(receive);};
  }
  function publish(value: OptionEarningsResponse) {
    if (value.snapshotId !== snapshot) return;
    const updates: ContractEarnings[] = [];
    for (const item of value.items) {
      const prior = latest.get(item.conid);
      if (!acceptsEarnings(prior?.item, item, prior?.evaluatedAt, value.evaluatedAt)) continue;
      latest.set(item.conid, {item, evaluatedAt: value.evaluatedAt});
      updates.push(item);
    }
    if (updates.length) for (const receive of listeners) receive(updates);
  }
  return {subscribe, publish, clear, current: (id: string) => latest.get(id)?.item};
}
