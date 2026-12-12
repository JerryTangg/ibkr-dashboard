import {useEffect,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent} from 'react';
import {deferredModule} from '../shared/lazy-module';
import {ArrowLeft,ArrowLeftRight,ChevronDown,Info,Minus,RefreshCw,SlidersHorizontal} from 'lucide-react';
import type {Interval} from '@backend/stock-kline/types';
import {Button} from '../shared/controls';
import {venueName} from '../watchlist/model';
import {useKline} from './use-kline';
import {adjacentSlot,averageSeries,buildTimeline,displayPrice,intervals,intervalNames,localTime,pricePrecision,readSlot,readingState,shares,signed,slotLabel,tone,locateObservation,observe,observationKey,type ChartMemory,type ChartViewport,type TimelineSlot} from './model';
import {Reading} from './reading';
import type {ChartControls,ChartView} from './chart';
import {loadedTradingDays,type LoadedTradingDay} from './trading-days';
import {TradingDayLocator,type OlderHistory} from './trading-day-locator';
import {measureCloses,measurementReadout,type Measurement} from './measurement';
import {MeasurementCard} from './measurement-card';
import '../research/research.css';
import './stock-kline.css';
import './review.css';
const Chart=deferredModule(()=>import('./chart').then(m=>({default:m.KlineChart})),'行情图表',<p className="kline-loading" role="status">正在打开图表…</p>);
export function StockKlinePage({id,onBack,onResearch,memory}:{id:string;onBack:()=>void;onResearch:(tab:'financials'|'calls')=>void;memory:ChartMemory}) {
  const [iv,setIv]=useState(memory.interval),[anchor,setAnchor]=useState(memory.anchor),[indicators,setIndicators]=useState(memory.indicators),[info,setInfo]=useState(false);
  const [latestVersion,setLatestVersion]=useState(0);
  const [dayOpen,setDayOpen]=useState(false),[daySelection,setDaySelection]=useState<string|null>(null);
  const [measurement,setMeasurement]=useState<Measurement|null>(null);
  const measureButton=useRef<HTMLButtonElement>(null),beforeMeasurement=useRef<ChartView|null>(null);
  const measurementViewport=useRef<ChartViewport>({range:null,follow:false}),chartControls=useRef<ChartControls>(null);
  const indicatorMenu=useRef<HTMLDetailsElement>(null),infoTrigger=useRef<HTMLButtonElement|null>(null);
  const page=useRef<HTMLElement>(null),chartHadFocus=useRef(false),recoveryFocus=useRef<Element|null>(null);
  const [preview,setPreview]=useState<string|null>(null),[announcement,setAnnouncement]=useState(''),selectedState=useRef<{key:string|null;kind:string}>({key:null,kind:''});
  const [clock,setClock]=useState(Date.now()),clockBase=useRef({server:0,client:0});
  const {data,version,error,paging,recovering,history,older,reconnect,cancelLocate,retry}=useKline(id,iv,anchor,memory.cache),title=useRef<HTMLHeadingElement>(null),lastPaint=useRef('');
  const measuring=measurement?.version===version?measurement:null;
  useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden)setClock(Date.now());},1000);return()=>clearInterval(timer);},[]);
  if(data&&clockBase.current.server!==data.serverTime)clockBase.current={server:data.serverTime,client:Date.now()};
  const cached=Object.values(memory.cache).sort((a,b)=>b.serverTime-a.serverTime)[0],stock=data?.instrument||cached?.instrument,zone=(stock?.market==='US'||/^(NASDAQ|NYSE|AMEX):/.test(id))?'America/New_York':'Asia/Hong_Kong',zoneName=zone==='America/New_York'?'纽约时间':'香港时间';
  const status=data?.status||cached?.status;
  const interrupted=status?.connection==='disconnected',rebuilding=status?.connection==='backfilling';
  const stateName=interrupted?'更新中断':rebuilding?'补齐中':status?.connection==='denied'?'无行情权限':status?.permission==='delayed'?'延迟'+(status.delaySeconds?' '+status.delaySeconds+'秒':''):status?.marketPhase==='lunch'?'午间休市':status?.marketPhase==='closed'?'已收盘':status?.marketPhase==='auction'?'收市竞价':status?.connection==='connected'&&status.liveAvailable&&status.permission==='realtime'?'盘中':data?.bars.length?'历史快照':'等待行情';
  useEffect(()=>{memory.interval=iv;memory.anchor=anchor;memory.indicators=indicators;},[iv,anchor,indicators,memory]);
  useEffect(()=>{if(stock){document.title='fomo · '+stock.name+' · 行情';title.current?.focus({preventScroll:true});}},[stock?.id]);
  const locateTiming=useRef<{at:number;interval:Interval}|null>(null),announced=useRef('');
  function select(key:string|null, fromDay=false){
    const chosen=key?readSlot(slots,key):null;if(key&&!chosen)return;
    const next=chosen?observe(id,chosen,iv):null;setPreview(null);setAnchor(next);memory.anchor=next;
    setDaySelection(fromDay?key:null);
    if(key)memory.follow=false;else{memory.follow=true;memory.range=null;delete memory.ranges[iv];setLatestVersion(n=>n+1);}
    announced.current=iv+':'+observationKey(next)+':'+key;
    setAnnouncement(chosen?'回看 '+describe(chosen)+(fromDay?'，首根已加载 '+localTime(chosen.start,zone).slice(0,5):''):'已回到最新');
  }
  function latest(){select(null);}
  function focusChart(force=false){
    if(force||document.activeElement===document.body)page.current?.querySelector<HTMLElement>('.kline-canvas')?.focus({preventScroll:true});
  }
  function recover(){recoveryFocus.current=document.activeElement;void reconnect();}
  function changeIv(value:Interval){
    if(iv===value)return;if(memory.range)memory.ranges[iv]=memory.range;
    setMeasurement(null);beforeMeasurement.current=null;setDayOpen(false);setDaySelection(null);
    setPreview(null);memory.range=anchor?memory.ranges[value]||null:null;memory.follow=!anchor;
    if(anchor){locateTiming.current={at:performance.now(),interval:value};setAnnouncement('保留 '+anchor.tradingDate+(anchor.kind==='instant'?' '+localTime(anchor.at,zone).slice(0,5):' 交易日')+'，正在定位 '+intervalNames[value]);}
    setIv(value);
  }
  const quote=data?.quote||cached?.quote,now=data?clockBase.current.server+Math.max(0,clock-clockBase.current.client):cached?.serverTime||Date.now(),stale=interrupted||rebuilding||!data;
  const gapKey=JSON.stringify(data?.gaps),missingKey=JSON.stringify(data?.missingSlots),calendarKey=JSON.stringify(data?.calendarSlots);
  const reached=interrupted?data?.calendarSlots.filter(t=>Date.parse(t)<now).length:0;
  // Clock/quote ticks do not rebuild history or redraw MA. Only a newly reached
  // verified slot, a bar change or changed gap/calendar evidence can do that.
  const slots=useMemo(()=>buildTimeline({bars:data?.bars||[],missingSlots:data?.missingSlots||[],calendarSlots:data?.calendarSlots||[],gaps:data?.gaps||[],interval:iv,zone,now,interrupted}),[data?.bars,iv,zone,interrupted,reached,gapKey,missingKey,calendarKey]);
  const location=anchor?locateObservation(anchor,slots,iv,zone,data?.calendarSlots||[]):null,selected=location?.slot?.key||null;
  const slot=preview?readSlot(slots,preview):anchor?location?.slot||null:readSlot(slots,null),bar=slot?.bar,precision=useMemo(()=>pricePrecision(data?.bars||[]),[data?.bars]),state=!slot&&anchor?(history==='locating'||!data||!data.bars.length&&status?.connection==='waiting'?'正在定位':history==='exhausted'?'无覆盖':'历史尚未取得'):readingState(slot,data?.bars.at(-1),interrupted);
  const series=useMemo(()=>averageSeries(data?.bars||[],slots,data?.gaps||[],{interval:iv,calendarSlots:data?.calendarSlots||[]}),[data?.bars,slots,gapKey,iv,calendarKey]);
  const averages=new Map(indicators.map(n=>[n,bar?series.get(n)?.get(bar.barKey)||null:null]));
  const days=useMemo(()=>iv.endsWith('m')?loadedTradingDays(data?.bars||[]):[],[data?.bars,iv]);
  const currency=stock?.currency||'—';
  const readout=useMemo(()=>measuring?measurementReadout(measuring,slots,data?.gaps||[],precision,interrupted||rebuilding,!data):null,
    [measuring,slots,gapKey,precision,interrupted,rebuilding,!!data]);
  const candidate=measuring&&measuring.phase!=='complete'?measuring.candidate:null;
  const previousCandidate=candidate?adjacentSlot(slots,candidate,-1):null;
  const nextCandidate=candidate?adjacentSlot(slots,candidate,1):null;
  const marks=measuring&&readout?{
    a:readout.start.slot?{start:readout.start.slot.start,tentative:measuring.phase==='start'||!readout.start.confirmed}:undefined,
    b:readout.end?.slot?{start:readout.end.slot.start,tentative:measuring.phase==='end'||!readout.end.confirmed}:undefined,
    shade:!!readout.result,
  }:null;
  const volumeBar=measuring?(readout?.end??readout?.start)?.slot?.bar:bar;

  function describe(chosen:TimelineSlot, price=false){
    return `${chosen.tradingDate} ${zoneName} ${slotLabel(chosen,iv,zone)} ${readingState(chosen,data?.bars.at(-1),interrupted||rebuilding)}`+
      (price&&chosen.bar?`，收 ${displayPrice(chosen.bar.close,precision)} ${currency}`:'');
  }

  function pick(key:string){
    if(!measuring){select(key);return;}
    if(measuring.phase==='complete')return;
    const chosen=readSlot(slots,key);if(!chosen)return;
    setMeasurement({...measuring,candidate:key});
    setAnnouncement(`${measuring.phase==='start'?'候选起点 A':'候选终点 B'} ${describe(chosen,true)}`);
  }

  function locateDay(day:LoadedTradingDay){
    const key=day.first.barKey;
    chartControls.current?.reveal(key);
    if(!measuring){select(key,true);return;}
    pick(key);
    setAnnouncement(`${day.date} ${zoneName}，首根已加载 ${localTime(day.first.periodStart,zone).slice(0,5)}`);
  }

  function exitMeasurement(toLatest=false){
    if(!toLatest&&beforeMeasurement.current)chartControls.current?.restore(beforeMeasurement.current,memory.follow,selected);
    beforeMeasurement.current=null;
    setMeasurement(null);
    if(toLatest)latest();else setAnnouncement('已退出两点测量，恢复原观察位置');
    measureButton.current?.focus({preventScroll:true});
  }

  function openMeasurement(){
    if(measuring){exitMeasurement();return;}
    if(!version||!data?.bars.length||!chartControls.current)return;
    const view=chartControls.current.capture();
    beforeMeasurement.current=view;
    if(!memory.follow&&view)memory.range=view.time;
    measurementViewport.current={range:view?.time??null,follow:false};
    const locked=location?.slot;
    setPreview(null);
    setMeasurement({version,phase:'start',candidate:locked?.bar?.state==='confirmed'?locked.key:chartControls.current.visibleBar()});
    setAnnouncement('两点测量，选择并确认起点 A');
    focusChart(true);
  }

  function confirmMeasurement(){
    if(!measuring||measuring.phase==='complete'||!readout)return;
    if(readout.issue){setAnnouncement(readout.issue);return;}
    const a=readout.start.slot!;
    if(measuring.phase==='start'){
      const next=adjacentSlot(slots,a.key,1);
      setMeasurement({version:measuring.version,phase:'end',a:a.key,candidate:next?.key??a.key});
      setAnnouncement(`已设起点 A ${describe(a,true)}。选择并确认终点 B`);
    }else{
      const b=readout.end!.slot!;
      const result=measureCloses(a.bar!.close,b.bar!.close,precision);
      setMeasurement({version:measuring.version,phase:'complete',a:a.key,b:b.key});
      const percent=result.percent??'涨跌幅无法计算，起点收盘价为零';
      setAnnouncement(`已确认终点 B ${describe(b,true)}。起点 A ${describe(a,true)}。收盘价变化 ${result.change} ${currency}，${percent}${readout.hasGap?'。两端之间有待核实数据缺口':''}`);
    }
    focusChart(true);
  }

  function restartMeasurement(){
    if(!measuring||measuring.phase==='start')return;
    const key=measuring.phase==='end'?measuring.a:chartControls.current?.visibleBar()??null;
    setMeasurement({version:measuring.version,phase:'start',candidate:key});
    setAnnouncement('选择并确认起点 A');
    focusChart(true);
  }

  function escape(event:KeyboardEvent<HTMLElement>){
    if(event.key!=='Escape'||event.defaultPrevented||dayOpen)return;
    if(indicatorMenu.current?.open){
      indicatorMenu.current.open=false;
      indicatorMenu.current.querySelector('summary')?.focus({preventScroll:true});
    }else if(info){setInfo(false);infoTrigger.current?.focus({preventScroll:true});}
    else if(measuring)exitMeasurement();
    else if((event.target as Element).closest('.kline-canvas'))latest();
    else return;
    event.preventDefault();
  }

  useLayoutEffect(()=>{
    if(!measurement||measuring)return;
    beforeMeasurement.current=null;
    setMeasurement(null);
    setAnnouncement('前复权版本已更新，已结束两点测量');
    if(document.activeElement===document.body)measureButton.current?.focus({preventScroll:true});
  },[measurement,measuring]);
  useEffect(()=>{
    if(!interrupted&&!rebuilding&&!recovering&&recoveryFocus.current){
      const old=recoveryFocus.current;recoveryFocus.current=null;
      if(!old.isConnected&&document.activeElement===document.body)requestAnimationFrame(()=>focusChart());
    }
    // A generation reset removes and recreates the canvas. Retain keyboard
    // ownership only if the user has not focused another control in between.
    if(data?.bars.length&&chartHadFocus.current&&document.activeElement===document.body)requestAnimationFrame(()=>focusChart());
  },[interrupted,rebuilding,recovering,data?.generation,!!data?.bars.length]);
  useEffect(()=>{const next=readSlot(slots,selected),old=selectedState.current;if(!measuring&&selected&&next?.bar&&old.key===selected&&old.kind&&old.kind!=='bar')setAnnouncement('所选时段已补齐 '+next.tradingDate+' '+slotLabel(next,iv,zone));selectedState.current={key:selected,kind:next?.kind||''};},[slots,selected,iv,zone]);
  const historyReasons={idle:'',locating:'正在定位 · 最多自动读取两页缓存历史',bounded:'该时段历史尚未取得，自动缓存读取已停止；可手动载入更早历史',cancelled:'已停止定位，保留原观察时刻','no-progress':'缓存分页没有更早数据，已停止定位',exhausted:'已到可用历史起点，该时段无覆盖',failed:'该时段历史读取失败，可重试','rate-limited':'历史读取已限流，请稍后重试',denied:'当前来源无此时段读取权限'};
  const uncovered=anchor&&!slot;
  const reason=uncovered?(status?.connection==='denied'?'无行情权限，保留原观察时刻':historyReasons[history]||location?.reason||'正在定位'):slot&&!bar?slot.reason:undefined;
  const coverage=uncovered&&data?'已加载 '+(data.bars[0]?.tradingDate||'—')+' 至 '+(data.bars.at(-1)?.tradingDate||'—')+'；归档窗口 '+(data.coverage.from?localTime(data.coverage.from,zone,true):'待核实')+' 至 '+(data.coverage.through?localTime(data.coverage.through,zone,true):'待核实'):'';
  const atFirstLoaded=selected&&selected===daySelection&&days.some(day=>day.first.barKey===selected);
  const locationLabel=anchor?(anchor.kind==='instant'?(atFirstLoaded?'首根已加载 ':'定位 ')+localTime(anchor.at,zone).slice(0,5):'按交易日定位 '+anchor.tradingDate):undefined;
  const historyDenied=status?.connection==='denied'||status?.connection==='unsupported'||history==='denied';
  const olderDisabled=!data||paging||data.exhausted||status?.connection==='denied'||status?.connection==='unsupported'||!data.nextBefore&&!data.historyRequest;
  const olderStatus=historyDenied?'当前来源无历史读取权限。':data?.exhausted?'已到可用历史起点。列表外的日期暂无已加载数据。':history==='no-progress'?'本次没有取得更早的柱。':history==='rate-limited'||history==='failed'?historyReasons[history]:data&&!data.nextBefore&&!data.historyRequest?'暂时没有可读取的更早历史。':'';
  const olderHistory:OlderHistory={
    label:paging?'正在读取更早历史…':data?.exhausted?'已到可用历史起点':'查看更早历史',
    disabled:olderDisabled,status:olderStatus,load:()=>{if(!olderDisabled)void older();},
  };
  useEffect(()=>{
    const key=iv+':'+observationKey(anchor)+':'+selected;
    if(!measuring&&anchor&&selected&&slot&&announced.current!==key){announced.current=key;setAnnouncement('回看 '+slot.tradingDate+' '+zoneName+' '+slotLabel(slot,iv,zone)+' '+state);}
    const timing=locateTiming.current;if(timing&&timing.interval===iv&&selected){performance.measure('stock-kline:locate',{start:timing.at,end:performance.now(),detail:{interval:iv,key:selected}});locateTiming.current=null;}
  },[iv,observationKey(anchor),selected]);
  function painted(last:NonNullable<typeof bar>){
    const key=last.barKey+':'+last.receivedAt+':'+last.close+':'+last.volumeShares;if(lastPaint.current===key)return;lastPaint.current=key;
    // Same-machine acceptance measures this directly. Cross-device reports must
    // additionally record clock uncertainty; a source timestamp is not a receive timestamp.
    const elapsed=Date.now()-Date.parse(last.receivedAt);if(elapsed>=0)performance.measure('stock-kline:receive-to-paint',{start:Math.max(0,performance.now()-elapsed),end:performance.now(),detail:{receivedAt:last.receivedAt,elapsedMs:elapsed,barKey:last.barKey,serverTime:data?.serverTime}});
  }
  return <section ref={page} className="research-page kline-page" aria-label="个股行情" onKeyDown={escape} onFocusCapture={e=>{chartHadFocus.current=!!(e.target as Element).closest('.kline-canvas');}}>
    <div className="kline-top"><a className="research-back" href="/watchlist" onClick={e=>{if(!e.metaKey&&!e.ctrlKey){e.preventDefault();onBack();}}}><ArrowLeft size={17}/>自选</a><span>{new Intl.DateTimeFormat('zh-CN',{timeZone:zone,month:'2-digit',day:'2-digit'}).format(new Date(now))} · {zoneName}</span></div>
    <header className="research-identity"><h1 ref={title} tabIndex={-1}>{stock?.name||id.split(':')[1]}</h1><span>{stock?venueName(stock):id.split(':')[0]} · {stock?.code||id.split(':')[1]}</span></header>
    <div className="research-tabs" role="group" aria-label="投研内容"><Button variant="bare" aria-pressed>行情</Button><Button variant="bare" onClick={()=>onResearch('financials')}>财务分析</Button><Button variant="bare" onClick={()=>onResearch('calls')}>电话会与说明会</Button></div>
    <div className="kline-quote"><div className="kline-quote-label">{stale?'最后有效报价':'最新报价'}<span> · 昨收 {displayPrice(quote?.previousSessionClose,precision)}</span></div><div className="kline-price"><strong>{displayPrice(quote?.last,precision)}</strong><span>{quote?.currency||stock?.currency||'—'}</span></div>
      <div className={'kline-change '+tone(quote?.change)}>{signed(quote?.change)} <span>({signed(quote?.changePct,true)})</span></div>
      <div className="kline-previous"><small>昨收</small><span>{displayPrice(quote?.previousSessionClose,precision)}</span></div>
      <div className="kline-clock"><span className={'kline-status '+(stale?'is-stale':stateName==='盘中'?'is-live':'')}>{stateName}</span><div>
        <time>{quote?.timeBasis==='source'?'行情源时间 ':'接收于 '}{localTime(quote?.timeBasis==='source'?quote.quoteAt:quote?.receivedAt||data?.lastReceivedAt,zone,true)} {stock?.market==='US'?'ET':'HKT'}</time>
        {quote?.timeBasis==='source'&&<small>接收于 {localTime(quote.receivedAt,zone,true)}</small>}</div></div>
    </div>
    <div className="kline-toolbar"><div className="kline-intervals" role="group" aria-label="K 线周期">{intervals.map(value=><Button key={value} variant="bare" className={['day','week','month'].includes(value)?'kline-low-frequency':''} aria-pressed={iv===value} onClick={()=>changeIv(value)}>{intervalNames[value]}</Button>)}
      <label className="kline-more"><select aria-label="更多 K 线周期" value={iv.endsWith('m')?'':iv} onChange={e=>changeIv(e.target.value as Interval)}><option value="" disabled>更多</option><option value="day">日K</option><option value="week">周K</option><option value="month">月K</option></select><ChevronDown size={13}/></label></div>
      <div className="kline-review-tools" role="group" aria-label="行情复盘工具">
        {iv.endsWith('m')&&<TradingDayLocator days={days} selectedDate={(readout?.end??readout?.start)?.slot?.tradingDate||slot?.tradingDate} interval={intervalNames[iv]} zone={zone} zoneName={zoneName}
          open={dayOpen} setOpen={setDayOpen} onSelect={locateDay} older={olderHistory}/>}
        <Button ref={measureButton} variant="ghost" className="kline-tool" aria-pressed={!!measuring} aria-disabled={!data?.bars.length&&!measuring} onClick={openMeasurement}><ArrowLeftRight size={17} aria-hidden="true"/>两点测量</Button>
      </div>
      <div className="kline-settings"><Button variant="bare" onClick={e=>{infoTrigger.current=e.currentTarget;setInfo(v=>!v);}} aria-expanded={info}>常规时段<span className="kline-mobile-dot"> · 前复权</span><ChevronDown size={13}/></Button><Button className="kline-adjustment" variant="bare" onClick={e=>{infoTrigger.current=e.currentTarget;setInfo(v=>!v);}} aria-expanded={info}>前复权<ChevronDown size={13}/></Button>
        <span className="kline-mobile-ma" data-period={indicators[0]}>{indicators.length>0&&<><Minus size={17}/>MA{indicators[0]}{indicators.length>1?' +'+(indicators.length-1):''}</>}</span>
        <details ref={indicatorMenu} className="kline-indicators"><summary><SlidersHorizontal size={16}/>指标<ChevronDown size={13}/></summary><div>{[5,10,20].map((n,i)=><label key={n}><input type="checkbox" checked={indicators.includes(n)} onChange={e=>setIndicators(old=>e.target.checked?[...old,n]:old.filter(v=>v!==n))}/><span style={{color:['#8761d2','#c88b2a','#4f86bd'][i]}}>MA{n}</span></label>)}</div></details></div>
    </div>
    {info&&<div className="kline-info"><Info size={16}/><div><p>港美正股常规交易时段，来源为富途 OpenD。固定前复权；历史与盘中口径通过同源核对后才连续更新。</p><p>香港午休及美股盘前、盘后和夜盘不进入本序列。成交量以股计，MA5／10／20 使用当前周期同版本收盘价。电脑关闭时显示已缓存历史。</p>{status?.reason&&<p>{status.reason}</p>}</div></div>}
    {error&&<div className="kline-notice" role="alert"><span>{error}</span>{!data?.bars.length&&<Button variant="bare" onClick={retry}><RefreshCw size={14}/>重新读取</Button>}</div>}
    {data?.bars.length||anchor||measuring ? <>
      {(interrupted||rebuilding||data?.gaps.some(g=>g.kind==='unknown'||g.kind==='disconnect'))&&<div className="kline-notice"><Info size={15}/><span>{interrupted||rebuilding?localTime(new Date(now).toISOString(),zone).slice(0,5)+' · '+((data?.bars.at(-1)||cached?.bars.at(-1))?.state==='confirmed'?'已收线末柱保留':'末柱已冻结 · 待核对')+'，缺失时段等待同源补齐。':'历史有尚未核实的区间，保留缺口与来源说明。'}</span><Button variant="bare" disabled={rebuilding||recovering} onClick={e=>{if(interrupted||rebuilding)recover();else{infoTrigger.current=e.currentTarget;setInfo(v=>!v);}}}><RefreshCw size={15}/>{rebuilding||recovering?'正在补齐':interrupted?'重新连接':'查看说明'}</Button></div>}
      <div className="kline-stage">
        {!measuring&&<Reading slot={slot} interval={iv} zone={zone} zoneName={zoneName} mode={preview?'临时查看':anchor?'回看':'跟随最新'} state={state} indicators={indicators} averages={averages} precision={precision}
          message={[reason,coverage].filter(Boolean).join("。 ")} location={locationLabel} targetDate={anchor?.tradingDate}
          onPrevious={slot&&adjacentSlot(slots,slot?.key||null,-1)?()=>select(adjacentSlot(slots,slot?.key||null,-1)!.key):null}
          onNext={slot&&adjacentSlot(slots,slot?.key||null,1)?()=>select(adjacentSlot(slots,slot?.key||null,1)!.key):null}
          onValid={slot&&!bar&&adjacentSlot(slots,slot.key,-1,true)?()=>{select(adjacentSlot(slots,slot.key,-1,true)!.key);requestAnimationFrame(()=>focusChart());}:null} onLatest={latest}/>}
        {!!data?.bars.length&&<div className={'kline-chart-wrap'+(interrupted||rebuilding?' has-notice':'')}>
          <Chart key={version} bars={data.bars} slots={slots} interval={iv} zone={zone} indicators={indicators} averages={series}
            activeKey={measuring?null:preview||selected} selectedKey={measuring?candidate:selected}
            controls={chartControls} viewport={measuring?measurementViewport.current:memory} measurement={marks}
            onSelect={pick} onPreview={key=>{if(!measuring)setPreview(key);}} onConfirm={measuring&&measuring.phase!=='complete'?confirmMeasurement:undefined} onPaint={painted} latestVersion={latestVersion}/>
          <div className="kline-volume-label">成交量 <b>{shares(volumeBar?.volumeShares)}{volumeBar?' 股':''}</b></div>
          {interrupted&&<span className="kline-gap-label">等待补齐</span>}
        </div>}
        {measuring&&readout&&<MeasurementCard phase={measuring.phase} readout={readout} interval={iv} zone={zone} zoneName={zoneName} currency={currency} precision={precision}
          previous={previousCandidate?()=>pick(previousCandidate.key):null} next={nextCandidate?()=>pick(nextCandidate.key):null}
          onConfirm={confirmMeasurement} onRestart={restartMeasurement} onExit={()=>exitMeasurement()} onLatest={()=>exitMeasurement(true)}/>}
      </div>
      <div className="kline-history"><Button size="small" variant="bare" aria-disabled={olderHistory.disabled} onClick={olderHistory.load}>{uncovered&&olderHistory.label==='查看更早历史'?'载入更早历史':olderHistory.label}</Button>
        {!dayOpen&&!uncovered&&olderHistory.status&&<small>{olderHistory.status}</small>}
        {history==='locating'&&<Button variant="bare" onClick={cancelLocate}>停止定位</Button>}</div>
    </> : <div className="kline-empty" role="status"><RefreshCw size={20} className={status?.connection==='waiting'?'spin':''}/><p>{status?.reason||'正在读取 '+intervalNames[iv]+' 行情…'}</p>{status?.connection==='unsupported'||status?.connection==='denied'?<Button variant="ghost" onClick={()=>onResearch('financials')}>查看财务分析</Button>:<Button variant="ghost" onClick={retry}>重新读取</Button>}</div>}
    <p className="kline-announcement" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
    <footer className="kline-source"><span>行情来源 <strong>富途 OpenD</strong></span><span>{data?.status.comparable?'同源前复权':'历史与盘中覆盖分别核验'}</span></footer>
    <p className="kline-attribution">TradingView Lightweight Charts™ · <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView</a></p>
  </section>;
}
