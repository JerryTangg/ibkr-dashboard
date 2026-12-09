import {useEffect, useState} from 'react';
import {Check, ChevronDown, ChartColumn} from 'lucide-react';
import {Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import type {FinancialMetric, FinancialPeriod, PeriodMaterials, Research, Statement} from '@backend/research/types';
import {Button} from '../shared/controls';
import {amountUnit, comparable, currencyNames, formatValue, modeNames, periodRange, statementNames, type Selection} from './model';
import {Directories, PeriodSources, SourceLink} from './materials';
import {IndicatorView} from './indicator-view';
import './indicators.css';

export function FinancialView({data, selection, change, materials, loading}: {
  data:Research;selection:Selection;change:(next:Partial<Selection>)=>void;materials:PeriodMaterials|null;loading:boolean;
}) {
  const [desktop,setDesktop]=useState(()=>matchMedia('(min-width:761px)').matches);
  useEffect(()=>{
    const media=matchMedia('(min-width:761px)');
    const update=()=>setDesktop(media.matches);
    media.addEventListener('change',update);
    return ()=>media.removeEventListener('change',update);
  },[]);
  const available=data.periods.filter(p=>p.mode===selection.mode);
  const window=comparable(data.periods,selection.mode,selection.end);
  const selected=available.find(p=>p.end===selection.selected)||window.at(-1);
  const metrics=data.metrics.filter(m=>m.statement===selection.statement);
  const metric=metrics.find(m=>m.id===selection.metric)||metrics[0];
  const chartPeriods=window.filter(p=>p.values[metric?.id]);
  function selectPeriod(period:FinancialPeriod) {change({selected:period.end});}
  function chooseMode(mode:Selection['mode']) {
    const next=data.periods.filter(p=>p.mode===mode);
    const end=next.find(p=>p.end===selected?.end)?.end||next.at(-1)!.end;
    change({mode,end,selected:end});
  }
  const indicatorPage=selection.statement==='highlights';
  return <div className="financial-workspace">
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
        <label className="research-select">截至<select aria-label="比较截至报告期" value={window.at(-1)?.end||''}
          onChange={e=>change({end:e.target.value,selected:e.target.value})}>
          {[...available].reverse().map(p=><option value={p.end} key={p.id}>{p.label}</option>)}</select><ChevronDown size={15}/></label>
        <label className="research-mobile-mode research-select"><span className="sr-only">期间口径</span><select aria-label="期间口径" value={selection.mode}
          onChange={e=>chooseMode(e.target.value as Selection['mode'])}>{Object.entries(modeNames).filter(([mode])=>data.periods.some(p=>p.mode===mode)).map(([mode,name])=><option key={mode} value={mode}>{name}</option>)}</select><ChevronDown size={15}/></label>
      </div>
    </div>
    {indicatorPage && selected ? <IndicatorView indicators={data.indicators||[]} periods={window} selected={selected}
      indicator={selection.indicator} chooseMetric={indicator=>change({indicator})} choosePeriod={selected=>change({selected})}/> : <>
    {desktop && metric && selected && <div className="research-chart">
      <div className="research-chart-title"><ChartColumn size={20}/><h2>{metric.label}</h2>
        <small>{metric.perShare?(currencyNames[selected.currency]||selected.currency)+'/股':amountUnit(selected.currency)} · {selected.standard}</small></div>
      <div className="research-chart-canvas" aria-label={metric.label+'，最近四期对比'}>
        {chartPeriods.length ? <ResponsiveContainer width="100%" height={235} minWidth={1} initialDimension={{width:800,height:235}}>
          <BarChart data={window.map(p=>({name:p.label,end:p.end,value:p.values[metric.id]?Number(formatValue(p.values[metric.id].value,metric,p.currency).replaceAll(',','')):null}))}
            margin={{top:24,right:12,left:0,bottom:0}} barCategoryGap="28%">
            <CartesianGrid vertical={false} stroke="#e9edf4"/><XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize:12,fill:'#61708a'}} minTickGap={0}/>
            <YAxis tick={{fontSize:12,fill:'#61708a'}} tickLine={false} axisLine={false} width={49}
              domain={[(min:number)=>Math.min(0,min),(max:number)=>Math.max(0,max)]}/>
            <Tooltip cursor={{fill:'#f4f5fb'}} formatter={(value)=>[value,metric.label]} contentStyle={{fontSize:13,borderRadius:6,borderColor:'#dce2ee'}}/>
            <Bar dataKey="value" maxBarSize={105} label={{position:'top',fontSize:13,fill:'#26334b'}} isAnimationActive={false}
              onClick={entry=>{const p=window.find(p=>p.end===entry.end);if(p)selectPeriod(p);}}>
              {window.map(p=><Cell key={p.id} fill={p.end===selected.end?'#4c62e5':'#a7b8e5'}/>)}
            </Bar>
          </BarChart>
        </ResponsiveContainer> : <p className="research-note">这组期间暂未披露该指标，可打开本期报表原文。</p>}
      </div>
    </div>}
    <div className="research-table-wrap">
      <table className="research-table"><caption className="sr-only">财务报表按报告期比较，选择列头可查看当期材料</caption>
        <thead><tr><th scope="col">指标 <small>{selected&&amountUnit(selected.currency)}</small></th>
          {window.map(p=><th scope="col" key={p.id} className={'research-desktop-value '+(p.end===selected?.end?'selected':'')}>
            <Button variant="bare" aria-pressed={p.end===selected?.end} onClick={()=>selectPeriod(p)}>
              {p.end===selected?.end&&<Check size={13}/>}<span>{p.label}</span></Button></th>)}
          <th scope="col" className="research-mobile-value">本期</th><th scope="col" className="research-mobile-value">同比</th>
        </tr></thead>
        <tbody>{metrics.map(row=><FinancialRow key={row.id} metric={row} selected={selected} periods={window}
          active={row.id===metric?.id} onSelect={()=>change({metric:row.id})}/>)}</tbody>
      </table>
      {!metrics.length&&<p className="research-empty-inline">暂未取得结构化科目，可从本期资料查看原始报表。</p>}
    </div>
    {selected && <details className="research-methodology"><summary>数据口径与计算说明</summary><p className="research-footnote">{selection.statement==='balance'?'期末余额 · '+selected.end.replaceAll('-','.'):modeNames[selected.mode]+' · '+periodRange(selected)}
      {' · 每股数据按原币/股。'}{window.some(p=>metrics.some(m=>p.values[m.id]?.derived))&&' 带 * 的单季数由相邻累计数计算。'}
      {' 同比按已取得的可比原值计算。缺值显示 —，同比基数为零或负数时显示不适用。'}</p></details>}
    </>}
    {selected && <PeriodSources period={selected} data={materials} loading={loading} openCalls={()=>change({tab:'calls'})} compact/>}
    <div className="research-provenance"><SourceLink item={data.source}/><span>核对于 {data.checkedAt.slice(0,10)}{data.stale?' · 上次数据':''}</span></div>
    <Directories items={data.directories}/>
  </div>;
}
function FinancialRow({metric,periods,selected,active,onSelect}: {
  metric:FinancialMetric;periods:FinancialPeriod[];selected:FinancialPeriod|undefined;active:boolean;onSelect:()=>void;
}) {
  const value=selected?.values[metric.id],yoy=value?.yoy;
  const show=(p:FinancialPeriod)=>{const v=p.values[metric.id];return v?formatValue(v.value,metric,p.currency)+(v.derived?' *':''):'—';};
  return <tr className={active?'active':''}>
    <th scope="row"><Button variant="bare" aria-pressed={active} onClick={onSelect} title={metric.sourceLabel}>{metric.label}{metric.perShare&&<small> {selected?.currency}/股</small>}</Button></th>
    {periods.map(p=><td key={p.id} className={'research-desktop-value '+(p.end===selected?.end?'selected':'')}
      title={p.values[metric.id] ? p.values[metric.id].value+' '+p.currency : '暂未披露'}>{show(p)}</td>)}
    <td className="research-mobile-value">{selected?show(selected):'—'}</td>
    <td className={'research-mobile-value '+(yoy&&Number(yoy)>0?'research-up':yoy&&Number(yoy)<0?'research-down':'')}>
      {yoy!=null?(Number(yoy)>0?'+':'')+yoy+'%':value?'不适用':'—'}</td>
  </tr>;
}
