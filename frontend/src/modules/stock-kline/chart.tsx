import {useEffect,useImperativeHandle,useLayoutEffect,useRef,type RefObject} from 'react';
import {CandlestickSeries,ColorType,CrosshairMode,HistogramSeries,LineSeries,createChart,type IChartApi,type ISeriesApi,type Time,type UTCTimestamp} from 'lightweight-charts';
import type {Bar,Interval} from '@backend/stock-kline/types';
import {adjacentSlot,averageSegments,displayPrice,localTime,pricePrecision,type ChartViewport,type TimelineSlot,type ViewRange} from './model';
import {dateTickWidth,layoutTimeAxis,shortTradingDate} from './trading-days';

const seconds=(s:string)=>Math.floor(Date.parse(s)/1000) as UTCTimestamp;
const periods=[5,10,20];
const daylight={background:'#ffffff',text:'#687b96',grid:'#e3e8f1',axis:'#e0e5ee',separator:'#E0E3EB',
  up:'#17876f',down:'#c8505c',averages:['#8761d2','#c88b2a','#4f86bd']};

// Lightweight Charts draws into canvas, so it needs resolved colors rather
// than CSS variables. The app stylesheet also uses these for the MA legend.
function chartPalette(host:HTMLElement,dark:boolean){
  if(!dark)return daylight;
  const css=getComputedStyle(host);
  const read=(name:string)=>css.getPropertyValue(name).trim();
  const line=read('--ph-line');
  if(!line || !read('--kline-ma-5'))return daylight;
  return {background:read('--ph-bg'),text:read('--ph-muted'),grid:line,axis:line,separator:line,
    up:read('--ph-gain'),down:read('--ph-loss'),averages:periods.map(n=>read('--kline-ma-'+n))};
}

function candleColors({up,down}:typeof daylight) {
  return {upColor:up,downColor:down,wickUpColor:up,wickDownColor:down};
}
export type ChartView = {logical:ViewRange;time:ViewRange|null;pivot:string|undefined;pivotIndex:number};
export type ChartControls = {
  capture:()=>ChartView|null;
  visibleBar:()=>string|null;
  reveal:(key:string)=>void;
  restore:(view:ChartView,follow:boolean,selectedKey:string|null)=>void;
};
type Props={bars:Bar[];slots:TimelineSlot[];interval:Interval;zone:string;indicators:number[];averages:Map<number,Map<string,string|null>>;
  activeKey:string|null;selectedKey:string|null;viewport:ChartViewport;controls:RefObject<ChartControls|null>;
  measurement: {a?: {start:string;tentative:boolean};b?: {start:string;tentative:boolean};shade:boolean}|null;
  onSelect:(key:string)=>void;onPreview:(key:string|null)=>void;onConfirm?:()=>void;onPaint:(bar:Bar)=>void;latestVersion:number};

function axisText(slot: TimelineSlot, interval: Interval, zone: string) {
  if (interval.endsWith('m')) return localTime(slot.start,zone).slice(0,5);
  return interval==='month' ? slot.tradingDate.slice(0,7) : slot.tradingDate.slice(5);
}

export function KlineChart(p:Props) {
  const palette=useRef(daylight);
  const host=useRef<HTMLDivElement>(null),chart=useRef<IChartApi|null>(null),candles=useRef<ISeriesApi<'Candlestick'>>(null),volumes=useRef<ISeriesApi<'Histogram'>>(null),lines=useRef(new Map<number,ISeriesApi<'Line'>[]>());
  const props=useRef(p);props.current=p;
  const prior=useRef<Bar[]>([]),programmatic=useRef(false),priorWhitespace=useRef(false);
  const priorSlots=useRef<string[]>([]);
  const gapShade=useRef<HTMLDivElement>(null),selection=useRef<HTMLDivElement>(null),selectionPrice=useRef<HTMLDivElement>(null),timeLabels=useRef<HTMLDivElement>(null),precision=useRef(2),tickKey=useRef('');
  const dividers=useRef<HTMLDivElement>(null),dividerKey=useRef('');
  const markerA=useRef<HTMLDivElement>(null),markerB=useRef<HTMLDivElement>(null),measurementShade=useRef<HTMLDivElement>(null);
  const pointer=useRef({down:false,touch:false,x:0,y:0,moved:false}),interacted=useRef(false);
  const wheelUntil=useRef(0);
  const suppressClick=useRef(false),longPress=useRef<ReturnType<typeof setTimeout>|null>(null);
  const cursorInput=useRef({serial:0,handled:0});
  function cancelPress(){if(longPress.current){clearTimeout(longPress.current);longPress.current=null;}}
  const previousSelection=useRef<string|null>(null);

  function placeMeasurement(api:IChartApi, width:number) {
    const {measurement}=props.current;
    const scale=api.timeScale();
    const a=measurement?.a?scale.timeToCoordinate(seconds(measurement.a.start)):null;
    const b=measurement?.b?scale.timeToCoordinate(seconds(measurement.b.start)):null;
    for (const [marker,x] of [[markerA.current,a],[markerB.current,b===a?null:b]] as const) {
      if (!marker) continue;
      marker.hidden=x===null||x<0||x>width;
      if (!marker.hidden&&x!==null) {
        marker.style.left=x+'px';
        const label=marker.firstElementChild as HTMLElement;
        label.style.left=Math.max(12,Math.min(width-12,x))-x+'px';
      }
    }
    if (measurementShade.current) {
      const left=Math.max(0,a??0),right=Math.min(width,b??0);
      measurementShade.current.hidden=!measurement?.shade||a===null||b===null||right<=left;
      if (!measurementShade.current.hidden) {
        measurementShade.current.style.left=left+'px';
        measurementShade.current.style.width=right-left+'px';
        measurementShade.current.style.height=api.panes()[0].getHeight()+'px';
      }
    }
  }

  function overlays(){
    const api=chart.current;if(!api)return;
    const {slots,activeKey,interval,zone}=props.current,last=props.current.bars.at(-1);
    const scale=api.timeScale(),width=scale.width(),spacing=scale.options().barSpacing;
    const first=slots.find(s=>!s.bar&&last&&s.start>last.periodStart),x=first?scale.timeToCoordinate(seconds(first.start)):null;
    if(gapShade.current){gapShade.current.hidden=x===null;if(x!==null){gapShade.current.style.left=Math.max(0,x-api.timeScale().options().barSpacing/2)+'px';gapShade.current.style.right=api.priceScale('right').width()+'px';}}
    const range=scale.getVisibleLogicalRange();
    const visibleSlots=range?slots.slice(Math.max(0,Math.floor(range.from)-1),Math.min(slots.length,Math.ceil(range.to)+2)):[];
    const points=visibleSlots.flatMap(slot=>{const x=scale.timeToCoordinate(seconds(slot.start));return x===null?[]:[{slot,x}];});
    const axis=layoutTimeAxis(points,interval,width,spacing);
    if (timeLabels.current) {
      const labels=[...axis.dates.map(({date,x})=>({date,x,text:shortTradingDate(date)})),
        ...axis.ticks.map(({slot,x})=>({date:undefined,x,text:axisText(slot,interval,zone)}))];
      const key=labels.map(({date,x,text})=>`${date??''}:${x}:${text}`).join('|');
      if (key!==tickKey.current) {
        timeLabels.current.replaceChildren(...labels.map(({date,x,text})=>{
          const label=document.createElement('span');label.style.left=x+'px';label.textContent=text;
          if(date){label.className='kline-date-tick';label.dataset.date=date;label.style.width=dateTickWidth+'px';}
          return label;
        }));
        tickKey.current=key;
      }
    }
    if (dividers.current) {
      const key=axis.dividers.map(({date,x})=>`${date}:${x}`).join('|');
      if (key!==dividerKey.current) {
        dividers.current.replaceChildren(...axis.dividers.map(({date,x})=>{
          const line=document.createElement('span');line.dataset.date=date;line.style.left=x+'px';return line;
        }));
        dividerKey.current=key;
      }
    }
    const active=slots.find(s=>s.key===activeKey),sx=active?scale.timeToCoordinate(seconds(active.start)):null,visible=sx!==null&&sx>=0&&sx<=width;
    if(selection.current){
      selection.current.hidden=!visible;
      if(visible){
        selection.current.style.left=sx+'px';const label=selection.current.firstElementChild as HTMLElement;
        const center=Math.max(30,Math.min(width-30,sx));
        label.style.left=center-sx+'px';
        label.style.visibility=axis.dates.some(day=>Math.abs(day.x-center)<dateTickWidth/2+28)?'hidden':'';
      }
    }
    if(selectionPrice.current){const y=active?.bar?candles.current?.priceToCoordinate(Number(active.bar.close)):null;selectionPrice.current.hidden=!visible||y==null||y<0||y>api.panes()[0].getHeight();if(y!=null){selectionPrice.current.style.top=y+'px';selectionPrice.current.style.width=width+'px';selectionPrice.current.firstElementChild!.textContent=displayPrice(active?.bar?.close,precision.current);}}
    placeMeasurement(api,width);
  }

  function setLogicalRange(range:ViewRange){
    const api=chart.current;if(!api)return;
    programmatic.current=true;
    api.timeScale().setVisibleLogicalRange(range);
    programmatic.current=false;
    overlays();
  }

  function reveal(key:string,force=false){
    const slots=props.current.slots,index=slots.findIndex(slot=>slot.key===key);
    const range=chart.current?.timeScale().getVisibleLogicalRange();
    if(!range||index<0||!force&&index>=range.from+1&&index<=range.to-1)return;
    const span=range.to-range.from;
    const from=Math.max(-.5,Math.min(index-span/2,slots.length-.5-span));
    setLogicalRange({from,to:from+span});
  }

  useImperativeHandle(p.controls,()=>({
    capture(){
      const scale=chart.current?.timeScale();
      const logical=scale?.getVisibleLogicalRange();if(!logical)return null;
      const slots=props.current.slots,time=scale?.getVisibleRange();
      const pivotIndex=Math.max(0,Math.min(slots.length-1,Math.round((logical.from+logical.to)/2)));
      return {logical,time:time?{from:Number(time.from),to:Number(time.to)}:null,pivot:slots[pivotIndex]?.key,pivotIndex};
    },
    visibleBar(){
      const scale=chart.current?.timeScale(),range=scale?.getVisibleLogicalRange();
      if(!scale||!range)return null;
      const slots=props.current.slots;
      for(let index=Math.min(slots.length-1,Math.ceil(range.to));index>=Math.max(0,Math.floor(range.from));index--){
        const slot=slots[index];if(!slot.bar)continue;
        const x=scale.timeToCoordinate(seconds(slot.start));
        if(x!==null&&x>=0&&x<=scale.width())return slot.key;
      }
      return null;
    },
    reveal(key){reveal(key,true);},
    restore(view,follow,selectedKey){
      previousSelection.current=selectedKey;
      const slots=props.current.slots,span=view.logical.to-view.logical.from;
      if(follow){const to=slots.length-.5;setLogicalRange({from:Math.max(-.5,to-span),to});return;}
      const index=slots.findIndex(slot=>slot.key===view.pivot);
      const shift=index<0?0:index-view.pivotIndex;
      setLogicalRange({from:view.logical.from+shift,to:view.logical.to+shift});
    },
  }),[]);

  useEffect(()=>{
    if(!host.current)return;
    const element=host.current;
    const scheme=element.closest('.iphone.page-watchlist')?window.matchMedia('(prefers-color-scheme: dark)'):null;
    const paint=palette.current=chartPalette(element,!!scheme?.matches);
    const local=(t:Time)=>new Intl.DateTimeFormat('zh-CN',{timeZone:props.current.zone,...(props.current.interval.endsWith('m')?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{month:'2-digit',day:'2-digit'})}).format(new Date(Number(t)*1000));
    const api=createChart(host.current,{autoSize:true,layout:{background:{type:ColorType.Solid,color:paint.background},textColor:paint.text,panes:{separatorColor:paint.separator},fontFamily:'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',fontSize:12,attributionLogo:true},
      grid:{vertLines:{color:paint.grid,style:2},horzLines:{color:paint.grid,style:2}},crosshair:{mode:CrosshairMode.Hidden},
      rightPriceScale:{borderVisible:false,minimumWidth:host.current.clientWidth<500?58:66,tickMarkDensity:1.5},
      timeScale:{borderColor:paint.axis,timeVisible:true,secondsVisible:false,barSpacing:12,rightOffset:.5,tickMarkFormatter:()=>'',minimumHeight:28,uniformDistribution:true,lockVisibleTimeRangeOnResize:true,allowShiftVisibleRangeOnWhitespaceReplacement:false},localization:{timeFormatter:local},
      handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},handleScale:{mouseWheel:true,pinch:true,axisPressedMouseMove:true},trackingMode:{exitMode:1}});
    chart.current=api;candles.current=api.addSeries(CandlestickSeries,{...candleColors(paint),borderVisible:false});
    volumes.current=api.addSeries(HistogramSeries,{priceFormat:{type:'volume'},priceLineVisible:false,lastValueVisible:false},1);
    // Repaint the existing chart and series without replaying bars, changing
    // the visible time range or losing an active selection or measurement.
    const recolor=()=>{
      const next=palette.current=chartPalette(element,!!scheme?.matches);
      api.applyOptions({
        layout:{background:{type:ColorType.Solid,color:next.background},textColor:next.text,panes:{separatorColor:next.separator}},
        grid:{vertLines:{color:next.grid},horzLines:{color:next.grid}},timeScale:{borderColor:next.axis},
      });
      candles.current?.applyOptions(candleColors(next));
      periods.forEach((period,i)=>lines.current.get(period)?.forEach(line=>line.applyOptions({color:next.averages[i]})));
    };
    scheme?.addEventListener('change',recolor);
    api.panes()[0].setStretchFactor(3);api.panes()[1].setStretchFactor(1.4);
    const slotAt=(param:{time?:Time})=>props.current.slots.find(s=>seconds(s.start)===param.time);
    const pick=(param:{time?:Time})=>{if(programmatic.current)return;if(pointer.current.moved||suppressClick.current){suppressClick.current=false;return;}const slot=slotAt(param);if(slot)props.current.onSelect(slot.key);};
    const cross=(param:{time?:Time})=>{
      if(programmatic.current||pointer.current.moved)return;
      if(pointer.current.touch||cursorInput.current.handled===cursorInput.current.serial)return;
      cursorInput.current.handled=cursorInput.current.serial;
      const slot=slotAt(param);
      props.current.onPreview(slot?.key||null);
    };
    api.subscribeCrosshairMove(cross);api.subscribeClick(pick);
    const viewport=()=>{
      overlays();if(programmatic.current||!interacted.current||!pointer.current.down&&performance.now()>wheelUntil.current)return;
      const range=api.timeScale().getVisibleRange();
      if(range)props.current.viewport.range={from:Number(range.from),to:Number(range.to)};
      props.current.viewport.follow=false;
    };
    api.timeScale().subscribeVisibleLogicalRangeChange(viewport);
    let resizeFrame=0;const resize=new ResizeObserver(()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(overlays);});resize.observe(host.current);
    return()=>{scheme?.removeEventListener('change',recolor);cancelPress();cancelAnimationFrame(resizeFrame);resize.disconnect();api.unsubscribeCrosshairMove(cross);api.unsubscribeClick(pick);api.timeScale().unsubscribeVisibleLogicalRangeChange(viewport);api.remove();chart.current=null;prior.current=[];priorSlots.current=[];lines.current.clear();tickKey.current='';dividerKey.current='';};
  },[]);
  useEffect(()=>{
    const api=chart.current;if(!api||!candles.current||!volumes.current)return;
    const {bars,slots,indicators,viewport,selectedKey}=props.current;
    const candle=(b:Bar)=>({time:seconds(b.periodStart),open:Number(b.open),high:Number(b.high),low:Number(b.low),close:Number(b.close),...(b.open===b.close?{color:'#79879b',wickColor:'#79879b'}:{})});
    const volume=(b:Bar)=>({time:seconds(b.periodStart),value:Number(b.volumeShares),color:Number(b.close)>=Number(b.open)?'#83bdad':'#dfa1a8'});
    const before=api.timeScale().getVisibleRange(),logicalBefore=api.timeScale().getVisibleLogicalRange(),first=prior.current.length===0,prepend=!first&&bars[0]?.barKey!==prior.current[0]?.barKey;
    programmatic.current=true;
    const missing=slots.filter(s=>!s.bar),digits=pricePrecision(bars),format={type:'price' as const,precision:digits,minMove:10**-digits};precision.current=digits;
    candles.current.applyOptions({priceFormat:format});
    if(!first&&!prepend&&!missing.length&&!priorWhitespace.current&&bars.length>=prior.current.length&&prior.current.every((b,i)=>b.barKey===bars[i]?.barKey)){
      const old=new Map(prior.current.map(b=>[b.barKey,b]));for(const b of bars)if(JSON.stringify(old.get(b.barKey))!==JSON.stringify(b)){const historical=b.barKey<prior.current.at(-1)!.barKey;candles.current.update(candle(b),historical);volumes.current.update(volume(b),historical);}
    }else{
      candles.current.setData(slots.map(s=>s.bar?candle(s.bar):{time:seconds(s.start)}));volumes.current.setData(slots.map(s=>s.bar?volume(s.bar):{time:seconds(s.start)}));
    }
    for(let i=0;i<periods.length;i++){
      const period=periods[i],segments=averageSegments(slots,p.averages.get(period)!),existing=lines.current.get(period)||[];
      // LWC 5.4 filters LineSeries whitespace before lineTo. Separate series
      // are required to avoid a visual bridge across an unverified interval.
      while(existing.length>segments.length)api.removeSeries(existing.pop()!);
      while(existing.length<segments.length)existing.push(api.addSeries(LineSeries,{color:palette.current.averages[i],lineWidth:1,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
      for(let j=0;j<segments.length;j++){existing[j].applyOptions({visible:indicators.includes(period),priceFormat:format});existing[j].setData(segments[j].map(v=>({time:seconds(v.key),value:Number(v.value)})));}
      lines.current.set(period,existing);
    }
    const count=slots.length;
    if(first){if(viewport.range)api.timeScale().setVisibleRange({from:viewport.range.from as UTCTimestamp,to:viewport.range.to as UTCTimestamp});else api.timeScale().setVisibleLogicalRange({from:Math.max(-.5,count-Math.max(10,Math.floor((host.current?.clientWidth||600)/45))-.5),to:count-.5});}
    else if(!viewport.follow&&logicalBefore){
      const old=priorSlots.current,locked=selectedKey&&old.includes(selectedKey)?selectedKey:null;
      const pivot=locked||old[Math.max(0,Math.min(old.length-1,Math.round((logicalBefore.from+logicalBefore.to)/2)))],oldIndex=old.indexOf(pivot),newIndex=slots.findIndex(s=>s.key===pivot);
      // Timestamp ranges clamp when an unfilled tail slot disappears. Keep
      // bar spacing and the selected/panned point's screen x instead; prepend
      // shifts logical indices by the number of newly loaded left slots.
      if(oldIndex>=0&&newIndex>=0){const offset=newIndex-oldIndex;api.timeScale().setVisibleLogicalRange({from:logicalBefore.from+offset,to:logicalBefore.to+offset});}
      else if(before)api.timeScale().setVisibleRange(before);
    }
    else if(viewport.follow){const range=api.timeScale().getVisibleLogicalRange();api.timeScale().setVisibleLogicalRange({from:Math.max(-.5,count-.5-(range?range.to-range.from:20)),to:count-.5});}
    prior.current=bars;priorSlots.current=slots.map(s=>s.key);priorWhitespace.current=missing.length>0;programmatic.current=false;overlays();
    const last=bars.at(-1);if(last){let second=0;const frame=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>props.current.onPaint(last));});return()=>{cancelAnimationFrame(frame);cancelAnimationFrame(second);};}
  },[p.bars,p.slots,p.indicators,p.averages]);
  useEffect(()=>{
    if(p.selectedKey&&p.selectedKey!==previousSelection.current)reveal(p.selectedKey);
    previousSelection.current=p.selectedKey;
  },[p.selectedKey,p.bars,p.slots]);
  useLayoutEffect(overlays,[p.activeKey,p.measurement?.a?.start,p.measurement?.b?.start,p.measurement?.shade]);
  const latestVersion=useRef(p.latestVersion);
  useEffect(()=>{
    if(p.latestVersion===latestVersion.current)return;
    latestVersion.current=p.latestVersion;
    const api=chart.current;if(!api)return;
    api.clearCrosshairPosition();const to=p.slots.length-.5,r=api.timeScale().getVisibleLogicalRange();
    setLogicalRange({from:Math.max(-.5,to-(r?r.to-r.from:20)),to});
  },[p.latestVersion]);
  function key(event:React.KeyboardEvent){
    if(p.measurement&&!p.onConfirm)return;
    if(event.key==='Enter'&&p.onConfirm){event.preventDefault();if(!event.repeat)p.onConfirm();return;}
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?p.slots[0]:event.key==='End'?p.slots.at(-1):adjacentSlot(p.slots,p.measurement?p.selectedKey:p.activeKey,event.key==='ArrowLeft'?-1:1);if(next)p.onSelect(next.key);
  }
  const active=p.slots.find(s=>s.key===p.activeKey);
  const keyboardHelp=p.onConfirm?'左右键移动候选，Enter 确认，Esc 退出测量':p.measurement?'两点测量已完成，Esc 结束测量':'左右键逐格查看，Home 和 End 到两端，Esc 回到最新';
  return <div className="kline-canvas" ref={host} tabIndex={0} role="region" aria-label={'股票 K 线与成交量，'+keyboardHelp} onKeyDown={key}
    onPointerMoveCapture={e=>{if(e.pointerType==='mouse'&&(e.movementX||e.movementY||cursorInput.current.serial===0))cursorInput.current.serial++;}}
    onContextMenu={e=>e.preventDefault()} onPointerLeave={()=>{cancelPress();p.onPreview(null);pointer.current.touch=false;}}
    onPointerDown={e=>{cancelPress();if(!e.isPrimary){pointer.current.moved=true;suppressClick.current=true;return;}suppressClick.current=false;pointer.current={down:true,touch:e.pointerType==='touch',x:e.clientX,y:e.clientY,moved:false};if(e.pointerType==='touch')longPress.current=setTimeout(()=>{if(!pointer.current.down||pointer.current.moved||!host.current)return;const time=chart.current?.timeScale().coordinateToTime(e.clientX-host.current.getBoundingClientRect().left),slot=p.slots.find(s=>seconds(s.start)===time);if(slot)p.onSelect(slot.key);},400);}}
    onPointerMove={e=>{const q=pointer.current;if(e.pointerType==='mouse')q.touch=false;if(q.down&&Math.hypot(e.clientX-q.x,e.clientY-q.y)>8){cancelPress();q.moved=true;interacted.current=true;p.viewport.follow=false;p.onPreview(null);requestAnimationFrame(overlays);}}}
    onPointerUp={()=>{cancelPress();suppressClick.current||=pointer.current.moved;pointer.current.down=false;pointer.current.moved=false;interacted.current=false;requestAnimationFrame(overlays);}} onPointerCancel={()=>{cancelPress();pointer.current.down=false;pointer.current.moved=false;suppressClick.current=true;interacted.current=false;}}
    onWheel={()=>{interacted.current=true;wheelUntil.current=performance.now()+250;p.viewport.follow=false;}}>
    <div ref={gapShade} hidden className="kline-gap-shade"/>
    <div ref={dividers} className="kline-session-dividers" aria-hidden="true"/>
    <div ref={timeLabels} className="kline-time-labels" aria-hidden="true"/>
    <div ref={selection} hidden className="kline-selection-line" data-time={active?.start} aria-hidden="true"><span>{active?axisText(active,p.interval,p.zone):''}</span></div>
    <div ref={selectionPrice} hidden className="kline-selection-price" aria-hidden="true"><span/></div>
    <div ref={measurementShade} hidden className="kline-measurement-shade" aria-hidden="true"/>
    <div ref={markerA} hidden className="kline-measurement-marker" data-marker="A" data-time={p.measurement?.a?.start} data-candidate={p.measurement?.a?.tentative} aria-hidden="true"><span>A</span></div>
    <div ref={markerB} hidden className="kline-measurement-marker" data-marker="B" data-time={p.measurement?.b?.start} data-candidate={p.measurement?.b?.tentative} aria-hidden="true"><span>B</span></div>
  </div>;
}
