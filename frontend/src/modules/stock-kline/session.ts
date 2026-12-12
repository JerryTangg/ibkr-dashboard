import type {Bar,BarsResponse,Interval,UpdatesResponse,ViewLease} from '@backend/stock-kline/types';
import {locateResponse,observationKey,type Observation} from './model';

export type Transport=<T>(path:string,signal:AbortSignal,method?:string,body?:unknown)=>Promise<T>;
export type HistoryState='idle'|'locating'|'bounded'|'cancelled'|'no-progress'|'exhausted'|'failed'|'rate-limited'|'denied';
type Sink={data:(value:BarsResponse|null,generation:number)=>void;error:(message:string)=>void;paging:(value:boolean)=>void;recovering:(value:boolean)=>void;history:(value:HistoryState)=>void};
type PageTicket={controller:AbortController;generation:number;automatic:boolean;done:Promise<boolean>;finish:(accepted:boolean)=>void};
export function pause(ms:number,signal:AbortSignal){return new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,ms);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});}

/** One instance owns one listing/interval/query and one private view lease. */
export class KlineSession {
  readonly controller=new AbortController();
  lease:ViewLease|null=null;
  data:BarsResponse|null=null;
  private generation=0;
  private page:PageTicket|null=null;
  private recovery:object|null=null;
  private locating:{controller:AbortController;key:string}|null=null;
  private locatedKey='';
  private versions=new Map<string,{cursor:number;bar:Bar}>();
  constructor(readonly id:string,readonly interval:Interval,private transport:Transport,private sink:Sink,private cached?:BarsResponse){}
  private active(){return !this.controller.signal.aborted;}
  private identity(value:BarsResponse){
    if(value.instrument.id!==this.id||value.interval!==this.interval||value.seriesId!==this.lease?.seriesId)throw Error('行情响应与当前证券、周期或视图不匹配');
  }
  private emit(value:BarsResponse|null){if(!this.active())return;this.data=value;this.sink.data(value,this.generation);}
  private bars(rows:Bar[],cursor:number){
    let changed=false;
    for(const bar of rows){const old=this.versions.get(bar.barKey);if(!old||old.cursor<=cursor){if(!old||JSON.stringify(old.bar)!==JSON.stringify(bar))changed=true;this.versions.set(bar.barKey,{cursor,bar});}}
    return !changed&&this.data?this.data.bars:[...this.versions.values()].map(v=>v.bar).sort((a,b)=>a.barKey.localeCompare(b.barKey));
  }
  private invalidate(generation:number){
    this.generation=generation;
    this.page?.controller.abort();this.page=null;this.sink.paging(false);
    this.locating?.controller.abort();this.locating=null;this.sink.history('idle');this.locatedKey='';
    this.versions.clear();this.cached=undefined;this.emit(null);
  }
  async open(){
    const lease=await this.transport<ViewLease>('views',this.controller.signal,'POST',{listingId:this.id,interval:this.interval,clientViewId:crypto.randomUUID()});
    this.lease=lease;
    if(!this.active()){void this.release();return;}
    if(lease.instrument.id!==this.id||lease.interval!==this.interval)throw Error('行情视图身份不匹配');
    await this.read();
  }
  async read(minimumGeneration=0){
    const value=await this.transport<BarsResponse>('views/'+this.lease!.viewId+'/bars',this.controller.signal);
    if(!this.active())return;this.identity(value);
    if(value.generation<minimumGeneration)throw Error('等待当前复权版本覆盖');
    if(value.generation<this.generation||value.generation===this.data?.generation&&value.cursor<this.data.cursor)return;
    const saved=this.cached;this.cached=undefined;
    // A generation identifies adjustment basis, not every historical revision.
    // Unobserved cursor changes can revise a bar outside this first page.
    const cached=saved?.seriesId===value.seriesId&&saved.generation===value.generation&&saved.cursor===value.cursor?saved:undefined;
    if(this.data&&(this.data.generation!==value.generation||this.data.cursor!==value.cursor))this.invalidate(value.generation);
    this.generation=value.generation;
    const fresh=this.data;
    if(cached)this.bars(cached.bars,cached.cursor);
    const bars=this.bars(value.bars,value.cursor);
    const left=fresh?.generation===value.generation?fresh:cached;
    const history=left&&left.seriesId===value.seriesId&&left.generation===value.generation&&left.bars[0]?.barKey<value.bars[0]?.barKey?{nextBefore:left.nextBefore,historyRequest:left.historyRequest,exhausted:left.exhausted}:{};
    this.emit({...value,...history,bars});
  }
  async poll(){
    const base=this.data;if(!base){await this.read();return;}
    if(!base.bars.length&&!['unsupported','denied'].includes(base.status.connection)){await this.read();return;}
    const update=await this.transport<UpdatesResponse>('views/'+this.lease!.viewId+'/updates?after='+base.cursor+'&generation='+base.generation,this.controller.signal);
    if(!this.active())return;
    if(update.generation<this.generation)return;
    if(base.generation!==this.generation&&update.generation===this.generation&&(!this.data||update.toCursor<=this.data.cursor))return;
    if(update.reset||update.generation!==this.generation){this.invalidate(update.generation);await this.read(update.generation);return;}
    // Pagination can finish during this await. Merge into the current state,
    // never the captured pre-request snapshot, and retain its left cursor.
    const fresh=this.data;if(!fresh)return;
    if(update.fromCursor!==base.cursor||update.toCursor<fresh.cursor)throw Error('行情差量游标不连续');
    const bars=this.bars(update.changedBars,update.toCursor);
    this.emit({...fresh,bars,cursor:update.toCursor,generation:update.generation,quote:update.quote,status:update.status,gaps:update.gaps,missingSlots:update.missingSlots,calendarSlots:update.calendarSlots,
      serverTime:update.serverTime,lastReceivedAt:update.lastReceivedAt,retryAfterMs:update.nextPollMs});
    this.sink.error('');
  }
  async run(){
    try{
      await this.open();let renewAt=Date.now()+15000;
      while(this.active()){
        await pause(Math.min(this.data?.retryAfterMs||750,Math.max(0,renewAt-Date.now())),this.controller.signal);if(!this.active())return;
        try{
          if(Date.now()>=renewAt){await this.transport('views/'+this.lease!.viewId+'/renew',this.controller.signal,'POST',{});renewAt=Date.now()+15000;}
          await this.poll();
        }catch(e){
          if(!this.active())return;
          if((e as {status?:number}).status===410)throw e;
          this.sink.error((e as Error).message);
          if(this.data)this.emit({...this.data,status:{...this.data.status,connection:'disconnected',liveAvailable:false,reason:'网页连接中断，保留最后有效数据'},retryAfterMs:2000});
          await pause(2000,this.controller.signal);
        }
      }
    }catch(e){if(this.active())throw e;}
  }
  private acceptPage(value:BarsResponse,ticket:PageTicket){
    if(!this.active()||this.page!==ticket||ticket.controller.signal.aborted)return false;
    this.identity(value);const fresh=this.data;
    if(!fresh||value.generation!==fresh.generation||value.generation!==ticket.generation)return false;
    const bars=this.bars(value.bars,value.cursor);
    this.emit({...fresh,bars,nextBefore:value.nextBefore,historyRequest:value.historyRequest,exhausted:value.exhausted,
      coverage:{from:value.coverage.from&&(!fresh.coverage.from||value.coverage.from<fresh.coverage.from)?value.coverage.from:fresh.coverage.from,through:fresh.coverage.through}});
    this.sink.error('');
    if(!ticket.automatic)this.sink.history(!value.exhausted&&bars[0]?.barKey===fresh.bars[0]?.barKey?'no-progress':'idle');
    return true;
  }
  async older({automatic=false,signal}:{automatic?:boolean;signal?:AbortSignal}={}):Promise<boolean>{
    const base=this.data;if(!base||!this.lease||base.exhausted)return false;
    if(this.page){
      if(!automatic)return false;
      const pending=this.page.done;if(!signal)return pending;
      return new Promise<boolean>(resolve=>{const aborted=()=>{signal.removeEventListener('abort',aborted);resolve(false);};signal.addEventListener('abort',aborted,{once:true});void pending.then(value=>{signal.removeEventListener('abort',aborted);resolve(value);});if(signal.aborted)aborted();});
    }
    if(base.status.connection==='denied'||base.status.connection==='unsupported'){this.sink.history('denied');return false;}
    if(automatic&&!base.nextBefore)return false; // Source acquisition is explicit.
    let finish!:(accepted:boolean)=>void;const done=new Promise<boolean>(resolve=>{finish=resolve;});
    const ticket:PageTicket={controller:new AbortController(),generation:base.generation,automatic,done,finish};this.page=ticket;this.sink.paging(true);let accepted=false;
    const combined=AbortSignal.any([this.controller.signal,ticket.controller.signal,...(signal?[signal]:[])]),first=base.bars[0]?.barKey;
    try{
      if(base.nextBefore){const value=await this.transport<BarsResponse>('views/'+this.lease.viewId+'/bars?before='+encodeURIComponent(base.nextBefore),combined);if(combined.aborted)return false;return accepted=this.acceptPage(value,ticket);}
      if(base.historyRequest){
        await this.transport('views/'+this.lease.viewId+'/history',combined,'POST',base.historyRequest);
        for(let i=0;i<12&&!combined.aborted;i++){
          await pause(1500,combined);if(combined.aborted)return false;
          const before=first?btoa(JSON.stringify({s:base.seriesId,g:base.generation,b:first})):null;
          const value=await this.transport<BarsResponse>('views/'+this.lease.viewId+'/bars'+(before?'?before='+encodeURIComponent(before):''),combined);
          if(value.bars.length||value.exhausted){if(combined.aborted)return false;return accepted=this.acceptPage(value,ticket);}
        }
        if(this.active()&&!combined.aborted){this.sink.history('failed');this.sink.error('更早历史尚未返回，可稍后重试');}
      }
      return false;
    }catch(e){
      if(!this.active()||combined.aborted||this.page!==ticket)return false;
      const code=(e as {status?:number}).status;
      if(code===409&&(e as {code?:string}).code==='GENERATION_CHANGED'){
        this.invalidate(ticket.generation+1);await this.read(ticket.generation+1);return false;
      }
      this.sink.history(code===429?'rate-limited':code===403?'denied':'failed');this.sink.error((e as Error).message);return false;
    }finally{
      // An old request cannot release a new query or generation's paging lock.
      if(this.page===ticket){this.page=null;if(this.active())this.sink.paging(false);}
      ticket.finish(accepted);
    }
  }
  async locate(anchor:Observation){
    if(!this.data||anchor.listingId!==this.id||!this.data.bars.length)return;
    const key=observationKey(anchor)+':'+this.data.generation;
    if(this.locatedKey===key)return;
    this.cancelLocate(false);this.locatedKey=key;
    if(!locateResponse(anchor,this.data).earlier)return;
    if(this.data.status.connection==='denied'||this.data.status.connection==='unsupported'){this.sink.history('denied');return;}
    const task={controller:new AbortController(),key};this.locating=task;this.sink.history('locating');
    const signal=AbortSignal.any([task.controller.signal,this.controller.signal,AbortSignal.timeout(8000)]);
    try{
      for(let pages=0;pages<2&&!signal.aborted;pages++){
        const data:BarsResponse|null=this.data;if(!data||!locateResponse(anchor,data).earlier)break;
        if(!data.nextBefore&&!this.page){this.sink.history(data.exhausted?'exhausted':'bounded');return;}
        const first:string|undefined=data.bars[0]?.barKey,cursor:string|null=data.nextBefore;
        const joined=!!this.page,accepted=await this.older({automatic:true,signal});
        if(joined)pages--;
        if(signal.aborted||this.locating!==task)return;
        if(!accepted)return;
        if(this.data&&locateResponse(anchor,this.data).slot){this.sink.history('idle');return;}
        if(this.data?.bars[0]?.barKey===first||(cursor!==null&&this.data?.nextBefore===cursor)){this.sink.history('no-progress');return;}
      }
      if(this.locating===task&&this.active())this.sink.history(this.data&&locateResponse(anchor,this.data).slot?'idle':this.data?.exhausted?'exhausted':'bounded');
    }finally{if(this.locating===task){this.locating=null;if(signal.aborted&&this.active())this.sink.history('cancelled');}}
  }
  cancelLocate(announce=true){
    this.locating?.controller.abort();this.locating=null;
    if(this.page?.automatic){this.page.controller.abort();this.page=null;this.sink.paging(false);}
    if(announce&&this.active())this.sink.history('cancelled');
  }
  async reconnect(){
    if(!this.lease||this.recovery||!this.active())return;
    const ticket={};this.recovery=ticket;this.sink.recovering(true);
    try{await this.transport('views/'+this.lease.viewId+'/history',this.controller.signal,'POST',{reason:'recover',before:null});if(this.active())this.sink.error('');}
    catch(e){if(this.active())this.sink.error((e as Error).message);}
    finally{if(this.recovery===ticket){this.recovery=null;if(this.active())this.sink.recovering(false);}}
  }
  private async release(){if(this.lease)try{await this.transport('views/'+this.lease.viewId,AbortSignal.timeout(2000),'DELETE');}catch{/* Lease expiry remains the fallback. */}}
  close(){this.controller.abort();this.cancelLocate(false);this.page?.controller.abort();this.page=null;void this.release();}
}
