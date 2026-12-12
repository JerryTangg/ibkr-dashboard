import {Fragment, useEffect, useState} from 'react';
import {ArrowRight, Check, ChevronDown, ChevronUp} from 'lucide-react';
import {Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import type {FinancialMetric, FinancialPeriod, PeriodMaterials, Research, Statement} from '@backend/research/types';
import {Button} from '../shared/controls';
import {amountUnit, comparable, formatValue, modeNames, modeSelection, periodRange, statementNames, trendName, type ChangeSelection, type Selection} from './model';
import {Directories, PeriodSources, SourceLink} from './materials';
import {IndicatorView} from './indicator-view';
import './indicators.css';
import {Evidence, metricUnit, StatementLineDetail} from './statement-detail';
import './statements.css';

export function FinancialView({data, selection, change, materials, loading, checkingDisclosure, disclosureIssues}: {
  data:Research;selection:Selection;change:ChangeSelection;materials:PeriodMaterials|null;loading:boolean;
  checkingDisclosure:boolean;disclosureIssues:string[];
}) {
  const [desktop,setDesktop]=useState(()=>matchMedia('(min-width:761px)').matches);
  useEffect(()=>{
    const media=matchMedia('(min-width:761px)');
    const update=()=>setDesktop(media.matches);
    media.addEventListener('change',update);
    return ()=>media.removeEventListener('change',update);
  },[]);
  const available=data.periods.filter(p=>p.mode===selection.mode);
  const window=data.statementHistory?.[selection.end+':'+selection.mode]||comparable(data.periods,selection.mode,selection.end);
  const selected=available.find(p=>p.end===selection.selected);
  const metrics=data.metrics.filter(m=>m.statement===selection.statement);
  const metric=metrics.find(m=>m.id===selection.metric)||metrics[0];
  const chartPeriods=window.filter(p=>p.values[metric?.id]);
  const reading=selected?.values[metric?.id],base=reading?.comparison;
  const history=selected?(data.statementHistory?.[selected.id]||comparable(data.periods,selection.mode,selected.end)):[];
  function openSegments() {
    change({metric:'revenue',line:'revenue'});
    change({segments:true,segmentPeriod:undefined},'push');
  }
  function closeLine() {const id=selection.line;change({line:undefined});requestAnimationFrame(()=>document.getElementById('statement-row-'+id)?.focus({preventScroll:true}));}
  function selectPeriod(period:FinancialPeriod) {change({selected:period.end,observed:period.end});}
  function chooseMode(mode:Selection['mode']) {
    change(modeSelection(data.periods,selection,mode));
  }
  const indicatorPage=selection.statement==='highlights';
  return <div className={'financial-workspace '+(selection.detail?'is-mobile-detail ':'')+(indicatorPage?'':'financial-statements')}
    onKeyDown={e=>{if(e.key==='Escape'&&selection.line&&!desktop){e.stopPropagation();closeLine();}}}>
    <div className="financial-toolbar">
      <nav className="financial-statement-nav" aria-label="财务报表">
        {(Object.keys(statementNames) as Statement[]).map(key=><button type="button" key={key} aria-pressed={selection.statement===key}
          onClick={()=>change({statement:key})}>{statementNames[key]}</button>)}
      </nav>
      <div className="financial-period-controls">
        <div className="research-mode" role="group" aria-label="财务期间口径">
          {(Object.keys(modeNames) as Selection['mode'][]).filter(mode=>data.periods.some(p=>p.mode===mode)).map(mode=>
            <Button key={mode} variant="bare" aria-pressed={selection.mode===mode} onClick={()=>chooseMode(mode)}>{modeNames[mode]}</Button>)}
        </div>
        <label className="research-select">截至<select aria-label="比较截至报告期" value={selection.end}
          onChange={e=>change({end:e.target.value,selected:e.target.value,observed:e.target.value})}>
          {!selected&&<option value="">暂无完整期间</option>}
          {[...available].reverse().map(p=><option value={p.end} key={p.id}>{p.label}</option>)}</select><ChevronDown size={15}/></label>
        <label className="research-mobile-mode research-select"><span className="sr-only">期间口径</span><select aria-label="期间口径" value={selection.mode}
          onChange={e=>chooseMode(e.target.value as Selection['mode'])}>{Object.entries(modeNames).filter(([mode])=>data.periods.some(p=>p.mode===mode)).map(([mode,name])=><option key={mode} value={mode}>{name}</option>)}</select><ChevronDown size={15}/></label>
      </div>
      <label className="research-select research-detail-picker"><span className="sr-only">详情报告期与口径</span>
        <select aria-label="详情报告期与口径" value={selected?.id||''} onChange={e=>{
          const p=data.periods.find(p=>p.id===e.target.value);if(p)change({mode:p.mode,end:p.end,selected:p.end,observed:p.end});
        }}>{!selected&&<option value="">暂无完整期间</option>}{[...data.periods].reverse().map(p=><option key={p.id} value={p.id}>{modeNames[p.mode]} · {p.label}</option>)}</select><ChevronDown size={15}/></label>
    </div>
    {selected && selected.end!==selection.observed && <p className="research-observation" role="status">按 {selection.observed} 的观察日期，显示最近完整{selection.mode==='annual'?'财年':'期间'} {selected.label}。</p>}
    {!selected ? <div className="research-empty"><h2>观察日期前暂无完整{modeNames[selection.mode]}期间</h2>
      <p>截至 {selection.observed} 尚未收录这一口径的完整报告期，请切换期间口径或选择其他报告期。</p></div> : <>
    {indicatorPage && selected ? <IndicatorView indicators={data.indicators||[]} periods={window} selected={selected}
      indicator={selection.indicator} chooseMetric={indicator=>change({indicator})} choosePeriod={selected=>change({selected,observed:selected})}
      detail={selection.detail} openDetail={indicator=>change({indicator,detail:true})} closeDetail={()=>change({detail:false})}
      showExtraTrend={desktop||!selection.detail}
      cumulative={data.periods.find(p=>p.end===selected.end&&p.mode==='cumulative')}
      openCumulative={()=>change({mode:'cumulative',end:selected.end,selected:selected.end})}
      materials={materials} company={data.instrument.name} checkingDisclosure={checkingDisclosure} disclosureIssues={disclosureIssues}/> : <>
    {desktop && !selection.segments && metric && selected && <div className="research-chart">
      <div className="statement-chart-heading"><div className="research-chart-title"><h2>{metric.label}</h2>
        <small>{metric.instant?'期末 '+selected.end:selected.label} · {metricUnit(metric,selected.currency)} · {selected.standard}</small></div>
        <div className="statement-chart-reading"><strong>{reading?formatValue(reading.value,metric,selected.currency):'—'}</strong>
          <span className={reading?.yoy&&Number(reading.yoy)>0?'research-up':reading?.yoy&&Number(reading.yoy)<0?'research-down':''}>同比 {reading?.yoy!=null?(Number(reading.yoy)>0?'+':'')+reading.yoy+'%':reading?.comparison?.value!=null&&Number(reading.comparison.value)<=0?'不适用':'—'}</span></div></div>
      <div className="statement-chart-caption"><p className="research-trend-name">{metric.instant?'最近四个报告期末':trendName(selection.mode)}</p>
        <span>上年同期{metric.instant?'末':''} {base?.period?.label||''} · {base?.value!=null?formatValue(base.value,metric,selected.currency):'本页暂未收录'}</span></div>
      <div className="research-chart-canvas" aria-label={metric.label+'，'+trendName(selection.mode)}>
        {chartPeriods.length ? <ResponsiveContainer width="100%" height={128} minWidth={1} initialDimension={{width:800,height:128}}>
          <BarChart data={window.map(p=>({name:p.label,end:p.end,value:p.values[metric.id]?Number(formatValue(p.values[metric.id].value,metric,p.currency).replaceAll(',','')):null}))}
            margin={{top:24,right:18,left:8,bottom:0}} barCategoryGap="28%">
            <CartesianGrid vertical={false} stroke="var(--research-chart-line, #e9edf4)"/>
            <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize:12,fill:'var(--research-chart-axis, #61708a)'}} minTickGap={0}/>
            <YAxis tick={{fontSize:12,fill:'var(--research-chart-axis, #61708a)'}} tickLine={false} axisLine={false} width={78}
              tickFormatter={v=>Number(v).toLocaleString('zh-CN',{maximumFractionDigits:3})}
              domain={[(min:number)=>Math.min(0,min)*1.3,(max:number)=>Math.max(0,max)*1.1]}/>
            <Tooltip cursor={{fill:'var(--research-chart-tip, #f4f5fb)'}} formatter={(value)=>[value,metric.label]}
              contentStyle={{fontSize:13,borderRadius:6,backgroundColor:'var(--research-chart-tip, #fff)',borderColor:'var(--research-chart-line, #dce2ee)'}}/>
            <Bar dataKey="value" maxBarSize={105} label={{position:'top',fontSize:13,fill:'var(--research-chart-ink, #26334b)'}} isAnimationActive={false}
              onClick={entry=>{const p=window.find(p=>p.end===entry.end);if(p)selectPeriod(p);}}>
              {window.map(p=><Cell key={p.id} fill={p.end===selected.end?'var(--research-chart-accent, #4c62e5)':'var(--research-chart-bar, #a7b8e5)'}/>)}
            </Bar>
          </BarChart>
        </ResponsiveContainer> : <p className="research-note">这组期间的科目本页暂未收录，可打开本期报表原文。</p>}
      </div>
      <div className="statement-desktop-evidence"><Evidence sources={reading?.sources||[]} derived={reading?.derived} fallback={selected.reports||materials?.reports} condensed/>
        {metric.id==='revenue'&&<button type="button" className="statement-segment-entry" onClick={openSegments}>看主营构成 <ArrowRight size={14}/></button>}</div>
    </div>}
    <div className="research-table-wrap">
      <table className="research-table"><caption className="sr-only">财务报表按报告期比较，选择列头可查看当期材料</caption>
        <thead><tr><th scope="col">科目 <small>{selected&&amountUnit(selected.currency)}</small></th>
          {window.map(p=><th scope="col" key={p.id} className={'research-desktop-value '+(p.end===selected?.end?'selected':'')}>
            <Button variant="bare" aria-pressed={p.end===selected?.end} onClick={()=>selectPeriod(p)}>
              {p.end===selected?.end&&<Check size={13}/>}<span>{p.label}</span></Button></th>)}
          <th scope="col" className="research-mobile-value">本期</th><th scope="col" className="research-mobile-value">同比</th>
        </tr></thead>
        <tbody>{metrics.map(row=><FinancialRow key={row.id} metric={row} selected={selected} periods={window} desktop={desktop}
          expanded={selection.line===row.id&&!desktop} active={row.id===metric?.id} history={history} fallback={materials?.reports||[]}
          close={closeLine} openSegments={openSegments} onSelect={()=>{
            if(desktop)change({metric:row.id});else if(selection.line===row.id)closeLine();else change({metric:row.id,line:row.id});
          }}/>)}</tbody>
      </table>
      {!metrics.length&&<p className="research-empty-inline">暂未取得结构化科目，可从本期资料查看原始报表。</p>}
    </div>
    {selected && <details className="research-methodology"><summary>数据口径与计算说明</summary><p className="research-footnote">{selection.statement==='balance'?'期末余额 · '+selected.end.replaceAll('-','.'):modeNames[selected.mode]+' · '+periodRange(selected)}
      {' · 每股数据按原币/股。'}{window.some(p=>metrics.some(m=>p.values[m.id]?.derived))&&' 带 * 的单季数由相邻累计数计算。'}
      {' 同比按已取得的可比原值计算。缺值显示 —，同比基数为零或负数时显示不适用。'}</p></details>}
    </>}
    {selected && <PeriodSources period={selected} data={materials} loading={loading} openCalls={()=>change({tab:'calls'})} compact/>}
    </>}
    <div className="research-provenance"><SourceLink item={data.source}/><span>核对于 {data.checkedAt.slice(0,10)}{data.stale?' · 上次数据':''}</span></div>
    <Directories items={data.directories}/>
  </div>;
}
function FinancialRow({metric,periods,selected,active,onSelect,desktop,expanded,history,fallback,close,openSegments}: {
  metric:FinancialMetric;periods:FinancialPeriod[];selected:FinancialPeriod|undefined;active:boolean;onSelect:()=>void;
  desktop:boolean;expanded:boolean;history:FinancialPeriod[];fallback:Research['directories'];close:()=>void;openSegments:()=>void;
}) {
  const value=selected?.values[metric.id],yoy=value?.yoy;
  const show=(p:FinancialPeriod)=>{const v=p.values[metric.id];return v?formatValue(v.value,metric,p.currency)+(v.derived?' *':''):'—';};
  return <Fragment><tr className={active?'active':''}>
    <th scope="row"><div className="statement-row-heading"><Button id={'statement-row-'+metric.id} variant="bare" aria-pressed={desktop?active:undefined}
      aria-expanded={!desktop?expanded:undefined} aria-controls={expanded?'line-detail-'+metric.id:undefined} onClick={onSelect} title={metric.sourceLabel}>
      <span>{metric.label}{metric.perShare&&<small> {selected?.currency==='CNY'?'元':selected?.currency==='USD'?'美元':selected?.currency}/股</small>}</span>
      {!desktop&&(expanded?<ChevronUp size={13}/>:<ChevronDown size={13}/>)}</Button>
      {desktop&&metric.id==='revenue'&&<button type="button" className="statement-desktop-entry" onClick={openSegments}>看主营构成 <ArrowRight size={12}/></button>}</div></th>
    {periods.map(p=><td key={p.id} className={'research-desktop-value '+(p.end===selected?.end?'selected':'')}
      title={p.values[metric.id] ? p.values[metric.id].value+' '+p.currency : '本页暂未收录'}>{show(p)}</td>)}
    <td className="research-mobile-value">{selected?show(selected):'—'}</td>
    <td className={'research-mobile-value '+(yoy&&Number(yoy)>0?'research-up':yoy&&Number(yoy)<0?'research-down':'')}>
      {yoy!=null?(Number(yoy)>0?'+':'')+yoy+'%':value?.comparison?.value!=null&&Number(value.comparison.value)<=0?'不适用':'—'}</td>
  </tr>{expanded&&selected&&<tr className="statement-inline-row"><td colSpan={3}><StatementLineDetail metric={metric} selected={selected}
    history={history} close={close} openSegments={openSegments} fallback={fallback}/></td></tr>}</Fragment>;
}
