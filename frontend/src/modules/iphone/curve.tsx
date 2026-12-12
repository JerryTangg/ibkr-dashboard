import {useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject} from 'react';
import {
  CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, XAxis, YAxis,
  useChartWidth, useXAxisInverseScale,
} from 'recharts';
import type {ComparisonSummary, PerformancePeriod} from '@backend/performance-comparison';
import {date} from '../shared/ui';
import {usd} from './balances';
import {apiFetch} from '../access/transport';
import {calendarAxis, chartRows, intervals, nearestClose, valueTicks} from './series';
import './curve.css';

type Rows = ReturnType<typeof chartRows>;
type Result = {key:string; rows:Rows} | {key:string; message:string};
type CalendarScale = (fraction:number)=>number;

const tickStyle={fontSize:11,fill:'var(--ph-muted)'};
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumSignificantDigits:12});

// Reuse the rendered scale: the label gutter and even the preview zoom vary by device.
function CaptureScale({targetRef}:{targetRef:RefObject<CalendarScale|null>}) {
  const inverse=useXAxisInverseScale();
  const width=useChartWidth();
  useLayoutEffect(()=>{
    targetRef.current=inverse && width ? fraction=>Number(inverse(fraction*width)) : null;
    return ()=>{targetRef.current=null;};
  },[inverse,width,targetRef]);
  return null;
}

function CurvePlot({rows}:{rows:Rows}) {
  const last=rows.length-1;
  const [index,select]=useState(last);
  const atFraction=useRef<CalendarScale|null>(null);
  const touchStart=useRef<{x:number;y:number}|null>(null);
  const selected=rows[index];
  const firstAt=rows[0].at, lastAt=rows[last].at;
  const calendar=useMemo(()=>calendarAxis(firstAt,lastAt),[firstAt,lastAt]);
  const ticks=useMemo(()=>valueTicks(rows),[rows]);
  const amount=usd(selected.nav);
  const day=selected.date;
  const readout=(rows[0].date.slice(0,4)!==rows[last].date.slice(0,4) ? day.slice(0,4)+'年' : '')
    +Number(day.slice(4,6))+'月'+Number(day.slice(6))+'日';

  function inspect(event:PointerEvent<HTMLDivElement>) {
    const rect=event.currentTarget.getBoundingClientRect();
    if (!rect.width || !atFraction.current) return;
    const at=atFraction.current((event.clientX-rect.left)/rect.width);
    if (Number.isFinite(at)) select(nearestClose(rows,at));
  }
  const keys:Record<string,number>={
    ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,
    Home:0,End:last,PageUp:index+10,PageDown:index-10,
  };
  return <>
    <div className="phone-curve-readout">
      <span>含入出金</span>
      <time>{readout}</time><b>{amount}</b>
    </div>
    <div className="phone-plot" role="slider" tabIndex={0} aria-label="选择净资产日期，单位美元"
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={index} aria-valuetext={date(day)+' '+amount}
      onKeyDown={event=>{
        if (!Object.hasOwn(keys,event.key)) return;
        event.preventDefault();
        select(Math.max(0,Math.min(last,keys[event.key])));
      }}
      onPointerDown={event=>{
        if (!event.isPrimary || event.button!==0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        touchStart.current=event.pointerType==='mouse' ? null : {x:event.clientX,y:event.clientY};
        if (event.pointerType==='mouse') inspect(event);
      }}
      onPointerMove={event=>{
        if (!event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        // Don't change the marker when a vertical scroll starts over the line.
        const start=touchStart.current;
        if (start && Math.abs(event.clientX-start.x)<Math.max(5,Math.abs(event.clientY-start.y))) return;
        touchStart.current=null;
        inspect(event);
      }}
      onPointerUp={event=>{
        if (!event.isPrimary || event.button!==0) return;
        if (!touchStart.current || Math.abs(event.clientY-touchStart.current.y)<8) inspect(event);
      }}>
      <LineChart responsive width="100%" height="100%" data={rows} margin={{top:8,right:7,bottom:0,left:2}} accessibilityLayer={false}>
          <CaptureScale targetRef={atFraction}/>
          <CartesianGrid vertical={false} stroke="var(--ph-line)" syncWithTicks/>
          <XAxis type="number" dataKey="at" scale="linear" domain={last ? [firstAt,lastAt] : [firstAt-43200000,firstAt+43200000]}
            ticks={calendar.ticks} tickFormatter={calendar.format} tick={tickStyle} axisLine={false}
            tickLine={{stroke:'var(--ph-muted)'}} tickSize={4} tickMargin={6} interval="preserveStartEnd" minTickGap={12} height={30}/>
          <YAxis width="auto" ticks={ticks} domain={[ticks[0],ticks[ticks.length-1]]} tickFormatter={compact.format}
            tick={tickStyle} axisLine={false} tickLine={false} tickMargin={6} interval={0}/>
          <ReferenceLine x={selected.at} stroke="var(--ph-muted)" strokeDasharray="2 2"/>
          <Line dataKey="value" name="净资产" type="linear" stroke="var(--ph-blue)" strokeWidth={2}
            strokeLinejoin="round" strokeLinecap="round" dot={false} activeDot={false} isAnimationActive={false}/>
          <ReferenceDot x={selected.at} y={selected.value} r={4} stroke="var(--ph-bg)" strokeWidth={1.5} fill="var(--ph-blue)" zIndex={500}/>
      </LineChart>
    </div>
  </>;
}

export function NavCurve({snapshot}:{snapshot:string}) {
  const [period, choose] = useState<PerformancePeriod>(() => {
    try {
      const saved = sessionStorage.getItem('fomo.nav-period');
      return intervals.find(([value]) => value === saved)?.[0] ?? 'all';
    } catch { return 'all'; }
  });
  const [attempt,retry] = useState(0);
  const [result,setResult] = useState<Result>();
  const key = JSON.stringify([snapshot,period,attempt]);
  const response = result?.key===key ? result : null;
  useEffect(()=>{
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        const params = new URLSearchParams({snapshot, period, method:'twr'});
        const res = await apiFetch('/api/v1/performance?'+params,{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
        if (!res.ok) throw Error(res.status===409 ? '账户数据已更新，请刷新总览' : '净资产走势读取失败');
        const body:ComparisonSummary=await res.json();
        const rows=chartRows(body,snapshot,period);
        if (!signal.aborted) setResult({key,rows});
      } catch(error) {
        if (!signal.aborted) setResult({key,message:error instanceof Error && error.name==='Error' && /^(账户|净资产|暂无)/.test(error.message)
          ? error.message : '净资产走势暂时不可用'});
      }
    }
    void load();
    return ()=>controller.abort();
  },[key,period,snapshot]);
  return <section aria-label="净资产走势，含入出金" className="phone-trend">
    <div className="phone-curve" aria-busy={!response}>
      {response && 'rows' in response ? <CurvePlot key={key} rows={response.rows}/> :
        <div role="status" className="phone-chart-state">{response
          ? <>{response.message}<button onClick={()=>retry(n=>n+1)}>重试</button></> : '正在读取净资产走势…'}</div>}
    </div>
    <div className="phone-period" role="group" aria-label="净资产图表期间">
      {intervals.map(([value,text])=><button key={value} aria-pressed={period===value} onClick={()=>{
        if (value!==period) {
          setResult(undefined); choose(value);
          try {sessionStorage.setItem('fomo.nav-period',value);} catch { /* Session storage may be unavailable. */ }
        }
      }}>{text}</button>)}
    </div>
  </section>;
}
