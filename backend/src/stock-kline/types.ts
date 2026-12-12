import type {Instrument} from '../watchlist/types';

export const intervals = ['1m','5m','15m','60m','day','week','month'] as const;
export type Interval = typeof intervals[number];
export type Bar = {
  barKey:string; tradingDate:string; periodStart:string; periodEnd:string; sourceTimeKey:string;
  open:string; high:string; low:string; close:string; volumeShares:string;
  state:'forming'|'ended'|'confirmed'; receivedAt:string;
};
export type Gap = {from:string;to:string;kind:'disconnect'|'unknown'|'no-trades'|'closed';reason:string;slot?:true};
export type Identity = {
  provider:'futu'; providerCode:string; providerSecurityId:string; exchange:string;
  securityType:'STOCK'; currency:string; timeZone:'Asia/Hong_Kong'|'America/New_York';
  session:'RTH'; adjustment:'qfq'; timeSemantics:'start'; factorFingerprint:string;
  timeRule?:'futu-rth-end-v2';
  evidence:{history:boolean;current:boolean;push:boolean;cashDividend:boolean;split:boolean;source:string};
};
export type Quote = {last:string;previousSessionClose:string|null;change:string|null;changePct:string|null;
  currency:string;quoteAt:string|null;receivedAt:string;timeBasis:'source'|'received'};
export type SourceStatus = {
  connection:'waiting'|'connected'|'disconnected'|'backfilling'|'denied'|'unsupported'|'error';
  permission:'realtime'|'delayed'|'unknown';delaySeconds:number|null;
  marketPhase:'open'|'lunch'|'closed'|'auction'|'unknown'; reason:string;
  historyAvailable:boolean;liveAvailable:boolean;comparable:boolean;
};
export type Head = {
  identity:Identity|null;quote:Quote|null;status:SourceStatus;bars:Bar[];gaps:Gap[];
  heartbeatAt:number;lastReceivedAt:string|null;historyStart:string|null;historyEnd:string|null;exhausted:boolean;
  expectedSlots?:string[];
};
export type HistoryTask = {id:string;kind:'initial'|'older'|'recover'|'revision';before:string|null;from:string|null;through:string|null;page:number};
export type Work = {seriesId:string;instrument:Instrument;interval:Interval;epoch:string;leaseUntil:number;
  capabilities?:{restartHistory:boolean};
  nextBatch:number;generation:number;identity:Identity|null;lastBar:Bar|null;historyStart:string|null;historyEnd:string|null;tasks:HistoryTask[]};
export type ViewLease = {viewId:string;seriesId:string;expiresAt:number;instrument:Instrument;interval:Interval;serverTime:number};
export type BarsResponse = {
  instrument:Instrument;interval:Interval;seriesId:string;generation:number;cursor:number;
  bars:Bar[];quote:Quote|null;status:SourceStatus;gaps:Gap[];missingSlots:string[];serverTime:number;
  nextBefore:string|null;historyRequest:{before:string|null}|null;exhausted:boolean;lastReceivedAt:string|null;
  coverage:{from:string|null;through:string|null};retryAfterMs:number;
  calendarSlots:string[];
};
export type UpdatesResponse = {fromCursor:number;toCursor:number;generation:number;reset:boolean;
  quote:Quote|null;changedBars:Bar[];gaps:Gap[];missingSlots:string[];calendarSlots:string[];status:SourceStatus;serverTime:number;lastReceivedAt:string|null;nextPollMs:number};
export const waitingStatus:SourceStatus={connection:'waiting',permission:'unknown',delaySeconds:null,marketPhase:'unknown',reason:'等待获准的行情采集器',historyAvailable:false,liveAvailable:false,comparable:false};
