import {useRef, useState} from 'react';
import {ArrowRight, ChevronDown, ChevronLeft} from 'lucide-react';
import {CartesianGrid, Label, LabelList, Line, LineChart, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import type {FinancialIndicator, FinancialPeriod, IndicatorGroup, IndicatorUnit, PeriodMaterials} from '@backend/research/types';
import {amountUnit, formatChange, formatIndicator, indicatorGroups, indicatorNumber, periodRange, trendName} from './model';
import {MaterialRows, SourceLink} from './materials';

type Props = {
  indicators: FinancialIndicator[];
  periods: FinancialPeriod[];
  selected: FinancialPeriod;
  indicator: string;
  chooseMetric: (id:string)=>void;
  choosePeriod: (end:string)=>void;
  detail:boolean;
  showExtraTrend:boolean;
  openDetail:(id:string)=>void;
  closeDetail:()=>void;
  cumulative?:FinancialPeriod;
  openCumulative:()=>void;
  materials:PeriodMaterials|null;
  company:string;
  checkingDisclosure:boolean;
  disclosureIssues:string[];
};

function Change({value,unit}: {value?:string|null;unit:IndicatorUnit}) {
  if (value == null) return <span className="indicator-missing" title="缺少可比同期或基数不适用">—</span>;
  const sign=Number(value);
  return <span className={sign>0?'indicator-up':sign<0?'indicator-down':''}>{formatChange(value,unit)}</span>;
}

export function IndicatorView({indicators, periods, selected, indicator, chooseMetric, choosePeriod, openDetail, closeDetail,
  showExtraTrend, cumulative, openCumulative, materials, company, checkingDisclosure, disclosureIssues}: Props) {
  const detail=useRef<HTMLElement>(null);
  const activeButton=useRef<HTMLButtonElement>(null);
  const active=indicators.find(m=>m.id===indicator) || indicators[0];
  if (!active) return <p className="research-empty-inline">暂未取得可比指标，可在三张财务报表及本期资料中核对。</p>;
  const group=active.group;
  const current=selected.indicatorValues?.[active.id];
  const comparison=current?.comparison;
  const weighted=active.id==='weightedRoe';
  const cumulativeValue=cumulative?.indicatorValues?.[active.id]?.value;
  const report=materials?.reports[0];
  const members=indicators.filter(m=>m.group===group);
  function selectGroup(next: IndicatorGroup) {
    const choices=indicators.filter(m=>m.group===next);
    const first=choices.find(m=>selected.indicatorValues?.[m.id]?.value != null) || choices[0];
    if (first) chooseMetric(first.id);
  }
  function inspect(id: string) {
    openDetail(id);
    if (window.matchMedia('(max-width:760px)').matches) {
      requestAnimationFrame(()=>{detail.current?.focus({preventScroll:true});window.scrollTo({top:0,behavior:'instant'});});
    }
  }
  return <div className="indicator-workspace">
    <nav className="indicator-groups" aria-label="指标分类">
      {(Object.keys(indicatorGroups) as IndicatorGroup[]).filter(g=>indicators.some(m=>m.group===g)).map(g=>
        <button type="button" key={g} aria-pressed={group===g} onClick={()=>selectGroup(g)}>{indicatorGroups[g]}</button>)}
    </nav>
    <section className="indicator-list" aria-label={indicatorGroups[group]+'指标'}>
      <table><thead><tr><th scope="col">指标</th><th scope="col">本期{active.unit==='amount'&&<small>{amountUnit(selected.currency)}</small>}</th><th scope="col">同比变化</th></tr></thead>
        <tbody>{members.map(m=>{
          const r=selected.indicatorValues?.[m.id];
          return <tr key={m.id} className={m.id===active.id?'is-chosen':''}>
            <th scope="row"><button type="button" ref={m.id===active.id?activeButton:undefined} aria-pressed={m.id===active.id}
              onClick={()=>inspect(m.id)}>{m.label}</button></th>
            <td onClick={()=>inspect(m.id)} title={r?.reason}>{r?.value!=null?formatIndicator(r.value,m.unit,selected.currency):'—'}</td>
            <td onClick={()=>inspect(m.id)}><Change value={r?.change} unit={m.unit}/></td>
          </tr>;
        })}</tbody>
      </table>
    </section>
    <section className="indicator-detail" ref={detail} tabIndex={-1} aria-label={'指标详情，'+active.label}>
      <button type="button" className="indicator-back" onClick={()=>{closeDetail();requestAnimationFrame(()=>activeButton.current?.focus());}}><ChevronLeft size={15}/>指标列表</button>
      <h2>{active.label}</h2><p className="indicator-period">{selected.label} · {selected.end} · {selected.standard}</p>
      <div className="indicator-reading"><strong>{current?.value==null?'—':formatIndicator(current.value,active.unit,selected.currency)}</strong>
        {active.unit==='amount'&&<small>{amountUnit(selected.currency)}</small>}
        {current?.change!=null&&<span>同比 <Change value={current.change} unit={active.unit}/></span>}</div>
      {current?.value==null && <p className="research-note">{current?.reason||'暂未取得本期数值'}</p>}
      {current?.value!=null && comparison?.period && comparison.value!=null ? <p className="indicator-comparison">{current.comparisonNote||current.source?.comparisonNote?'上年原披露':'上年同期'} <strong>{comparison.period.label}</strong> · {formatIndicator(comparison.value,active.unit,selected.currency)}
        {active.unit==='amount'&&<> {amountUnit(selected.currency)}</>}
        {comparison.source&&<SourceLink item={{...comparison.source,title:'基期原文'}}/>}</p> : null}
      {current?.value!=null && current.change==null && <p className="research-note indicator-comparison-reason">{comparison?.reason||'缺少可比基期，暂不计算同比。'}</p>}
      {weighted && <>
        {checkingDisclosure && <p className="research-note" role="status">正在核对本季加权 ROE 原文…</p>}
        {current?.source ? <section className="indicator-original"><h3>披露原文</h3>
          <MaterialRows items={[{...current.source,title:current.source.title.slice(Math.max(0,current.source.title.indexOf(selected.end.slice(0,4)+'年'))),
            source:company+' · 第 '+current.source.page+' 页',published:undefined,format:undefined,language:undefined}]}/>
        </section> : report && <SourceLink item={{...report,title:'查看本季报表'}}/>}
        {selected.mode==='quarterly' && cumulative && cumulativeValue!=null && <button type="button" className="indicator-cumulative" onClick={openCumulative}>
          <span><small>同一截止日 · {cumulative.label.replace(/^(?:FY)?\d{4}\s*/, '').replace(/累计$/, '')}累计</small><strong>{formatIndicator(cumulativeValue,active.unit,selected.currency)}</strong></span>
          <span>查看累计 <ArrowRight size={14}/></span></button>}
        {!checkingDisclosure && disclosureIssues.length>0 && <p className="research-note indicator-source-issue" role="status">{[...new Set(disclosureIssues)].join(' ')}</p>}
      </>}
      {weighted ? showExtraTrend && <CollapsedTrend key={active.id} metric={active} periods={periods} selected={selected} choosePeriod={choosePeriod}/> :
        <IndicatorTrend metric={active} periods={periods} selected={selected} choosePeriod={choosePeriod}/>}
      <details className="indicator-method" key={active.id}><summary><span>计算口径</span> {active.formula}<ChevronDown aria-hidden="true" size={14}/></summary>
        <p>{periodRange(selected)} · {selected.standard}</p>
        {current?.source?.archiveUrl&&<p><SourceLink item={{...current.source,url:current.source.archiveUrl,title:'已核验原文留存版 · 第 '+current.source.page+' 页'}}/></p>}
        {current?.inputs?.length ? <dl>{current.inputs.map(i=><div key={i.label}><dt>{i.label}</dt>
          <dd>{formatIndicator(i.value,'amount',selected.currency)} {amountUnit(selected.currency)}</dd></div>)}</dl> : null}
      </details>
    </section>
  </div>;
}

function CollapsedTrend(props:Parameters<typeof IndicatorTrend>[0]) {
  const [open,setOpen]=useState(false);
  return <details className="indicator-extra-trend" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{trendName(props.selected.mode)}</summary>
    {open&&<IndicatorTrend {...props}/>}
  </details>;
}

function IndicatorTrend({metric,periods,selected,choosePeriod}: {
  metric:FinancialIndicator;periods:FinancialPeriod[];selected:FinancialPeriod;choosePeriod:(end:string)=>void;
}) {
  const unit=metric.unit;
  const series=periods.map(p=>{
    const raw=p.indicatorValues?.[metric.id]?.value;
    return {name:p.label,end:p.end,value:raw==null?null:indicatorNumber(raw,unit,p.currency)};
  });
  const numbers=series.flatMap(p=>p.value==null?[]:[p.value]);
  const ticks=trendTicks(numbers);
  const selectedPoint=series.find(p=>p.end===selected.end);
  // Local valleys have space under the dot unless it is close to the axis.
  // Reserve 20px of the 111px mobile plot for the label and dot clearance.
  const lowerLimit=ticks[0]+(ticks[ticks.length-1]-ticks[0])*20/111;
  function labelBelow(i:number) {
    const value=series[i]?.value;
    if(value==null||value<lowerLimit)return false;
    const left=series[i-1]?.value??value,right=series[i+1]?.value??value;
    return value<=Math.min(left,right) && value<Math.max(left,right);
  }
  const label=(v:unknown)=>v==null?'':Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+
    (unit==='percent'?'%':unit==='turns'?'次':unit==='times'?'倍':'');
  return <div className="indicator-trend" aria-label={metric.label+'历史趋势'}>
    <h3>{trendName(selected.mode)}</h3>
    {ticks.length>0 ? <div className="indicator-plot" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%" minWidth={1} initialDimension={{width:460,height:172}}>
        <LineChart data={series} margin={{top:26,bottom:4,left:0,right:27}} accessibilityLayer={false}
          onClick={s=>{const p=series.find(v=>v.name===s.activeLabel);if(p)choosePeriod(p.end);}}>
          <CartesianGrid vertical={false} stroke="var(--research-chart-line, #e2e6f0)" strokeDasharray="3 4"/>
          <XAxis dataKey="name" padding={{left:24,right:8}} tick={false} height={3} axisLine={{stroke:'var(--research-chart-line, #dae0eb)'}} tickLine={false}/>
          <YAxis domain={[ticks[0],ticks[ticks.length-1]]} ticks={ticks} width={53} tickFormatter={v=>Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2})+(unit==='percent'?'%':'')}
            axisLine={false} tickLine={false} tick={{fontSize:11,fill:'var(--research-chart-axis, #627089)'}}/>
          <Tooltip formatter={(v)=>[label(v),metric.label]} contentStyle={{fontSize:12,borderRadius:5,
            backgroundColor:'var(--research-chart-tip, #fff)',borderColor:'var(--research-chart-line, #dce2ec)'}}/>
          <Line dataKey="value" stroke="var(--research-chart-accent, #5060cf)" strokeWidth={2}
            dot={{r:3.5,fill:'var(--research-chart-surface, #fff)',strokeWidth:2}} activeDot={{r:5}}
            connectNulls={false} isAnimationActive={false}>
            <LabelList dataKey="value" position="top" offset={8} fontSize={12} fill="var(--research-chart-ink, #35415b)" formatter={label}
              content={props=><Label {...props} className={labelBelow(props.index??-1)?'indicator-low-label':undefined}/>}/>
          </Line>
          {selectedPoint?.value!=null && <ReferenceDot x={selectedPoint.name} y={selectedPoint.value} r={4.5}
            fill="var(--research-chart-accent, #485aca)" stroke="var(--research-chart-surface, #fff)" strokeWidth={1.5}/>}
        </LineChart>
      </ResponsiveContainer>
    </div> : <p className="indicator-no-chart">所选期间暂无可绘制的数值。</p>}
    <div className="indicator-history" role="group" aria-label="选择历史报告期">{series.map((p,index)=>
      <button key={p.end} type="button" onClick={()=>choosePeriod(p.end)} aria-pressed={p.end===selected.end}
        style={{left:(series.length===1?50:index*100/(series.length-1))+'%'}}
        aria-label={p.name+'，'+(p.value==null?'暂无数据':label(p.value))}><span className="indicator-year-full">{p.name}</span>
        <span className="indicator-year-short" aria-hidden="true">{p.name.replace(/^(?:FY)?20(\d{2})\s+/, '$1 ').replace('一季度累计','一季').replace(' 年度','年')}</span></button>)}</div>
  </div>;
}

function trendTicks(values:number[]) {
  if (!values.length) return [];
  const min=Math.min(...values), max=Math.max(...values);
  const span=max-min || Math.max(0.04,Math.abs(max)*0.05);
  const target=span/3;
  const power=10**Math.floor(Math.log10(target));
  const step=([1,2,2.5,5,10].find(n=>n*power>=target)||10)*power;
  const low=Math.floor((min-span*0.04)/step);
  const high=Math.ceil((max+span*0.04)/step);
  return Array.from({length:high-low+1},(_,i)=>Number(((low+i)*step).toPrecision(12)));
}
