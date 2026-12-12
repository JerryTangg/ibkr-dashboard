import {useEffect, useRef, useState} from 'react';
import {ArrowLeft, CalendarDays, ChevronDown, Copy} from 'lucide-react';
import type {FinancialPeriod, PeriodMaterials, Research} from '@backend/research/types';
import {Button} from '../shared/controls';
import {Directories, MaterialRows, MeetingIcon, SourceLink} from './materials';
import {modeNames, type Selection} from './model';

export function CallsView({data,selection,change,materials,loading}: {
  data:Research;selection:Selection;change:(next:Partial<Selection>)=>void;materials:PeriodMaterials|null;loading:boolean;
}) {
  const periods=[...data.periods].filter(p=>p.mode===selection.mode).reverse();
  const selected=periods.find(p=>p.end===selection.selected);
  const index=useRef<HTMLDivElement>(null);
  useEffect(()=>{index.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});},[selected?.end]);
  function choose(p:FinancialPeriod) {change({selected:p.end,end:p.end,observed:p.end});}
  const meetings=materials?.meetings||[];
  return <div className="research-calls">
    <aside className="research-meeting-index" aria-label="会议报告期"><h2>会议记录</h2>
      <p className="research-note">按{modeNames[selection.mode]}报告期</p>
      <div ref={index}>{periods.map(p=><Button variant="bare" key={p.id} aria-pressed={selected?.end===p.end} onClick={()=>choose(p)}>
        <strong>{p.label}</strong><small>{p.end.replaceAll('-','.')} 期末</small></Button>)}</div>
    </aside>
    <section className="research-call-reader" aria-busy={loading}>
      <label className="research-mobile-meeting-select research-select">会议报告期<select value={selected?.end||''} aria-label="会议报告期"
        onChange={e=>{const next=periods.find(p=>p.end===e.target.value);if(next)choose(next);}}>
        {periods.map(p=><option key={p.id} value={p.end}>{p.label}</option>)}</select><ChevronDown size={15}/></label>
      <div className="research-call-heading"><MeetingIcon/><div><h2>{selected?.label} · 电话会与说明会</h2>
        <p>{data.instrument.name} · 当期官方材料</p></div></div>
      {loading ? <p className="research-loading" role="status">正在核对本期会议资料…</p> :
        meetings.length ? meetings.map((meeting,i)=><article className="research-meeting" key={meeting.title+i}>
          <h3>{meeting.title}</h3><p className="research-note">{meeting.kind}
            {!meeting.time&&meeting.date&&<> · <CalendarDays size={14}/>{meeting.date}</>}
            {meeting.time&&<> · <CalendarDays size={14}/>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'}).format(new Date(meeting.time))} 北京时间</>}</p>
          <MaterialRows items={meeting.materials.filter(item=>!/音频|回放/.test(item.title))}/>
          {!!meeting.materials.filter(item=>/音频|回放/.test(item.title)).length&&<details className="research-call-extras"><summary>音频与回放</summary>
            <MaterialRows items={meeting.materials.filter(item=>/音频|回放/.test(item.title))}/></details>}
          {meeting.excerpt&&<details className="research-excerpt"><summary>管理层发言摘录 · {meeting.excerpt.speaker}</summary><p className="research-note">英文原文节选</p>
            <blockquote>{meeting.excerpt.text}</blockquote>
            {!meeting.materials.some(m=>m.url===meeting.excerpt?.url)&&<SourceLink item={{title:'阅读完整发言',url:meeting.excerpt.url,source:'官方文字稿'}}/>}</details>}
          {!!meeting.questions?.length&&<section className="research-questions"><h3>分析师问答</h3>
            {meeting.questions.some(q=>!q.verifiedAnchor)&&<p className="research-note">在官方文字稿中按姓名查找。</p>}
            {meeting.questions.map(q=><div className="research-question" key={q.speaker}>
              <div><strong>{q.speaker}</strong>{q.firm&&<small>{q.firm}</small>}</div>
              {q.verifiedAnchor && q.url?.includes('#') ? <SourceLink item={{title:'定位提问',url:q.url,source:'官方文字稿'}}/> : <NameCopy name={q.speaker}/>}
            </div>)}</section>}
        </article>) : <div className="research-meeting-empty"><h3>暂未收录本期会议</h3>
          <p>可从下方公司投资者关系或披露网站，查看电话会、业绩说明会和活动记录。</p></div>}
      {!loading&&materials?.issues.map((issue,i)=><p key={i} className="research-note" role="status">{issue}</p>)}
      {!!materials?.reports.filter(r=>!meetings.some(m=>m.materials.some(file=>file.url===r.url))).length && <section className="research-related-reports"><h3>同一期财报与材料</h3>
        <MaterialRows items={materials.reports.filter(r=>!meetings.some(m=>m.materials.some(file=>file.url===r.url)))}/></section>}
      <Directories items={data.directories}/>
      <Button variant="ghost" className="research-return-financials" onClick={()=>change({tab:'financials'})}><ArrowLeft size={16}/>返回 {selected?.label} 财务</Button>
    </section>
  </div>;
}

function NameCopy({name}:{name:string}) {
  const [state,setState]=useState<''|'copied'|'manual'>(''),input=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(state==='manual'){input.current?.focus();input.current?.select();}
    if(state==='copied'){const timer=setTimeout(()=>setState(''),3000);return ()=>clearTimeout(timer);}},[state]);
  async function copy() {try {if(!navigator.clipboard?.writeText)throw Error('CLIPBOARD_UNAVAILABLE');
    await navigator.clipboard.writeText(name);setState('copied');}catch{setState('manual');}}
  return <div className="research-copy-name"><Button variant="ghost" size="small" onClick={()=>void copy()} aria-label={'复制 '+name+' 的姓名'}>
    <Copy size={15}/>{state==='copied'?'已复制':'复制姓名'}</Button>
    {state==='copied'&&<span className="sr-only" role="status">已复制 {name}</span>}
    {state==='manual'&&<label><span>请选中复制</span><input ref={input} readOnly value={name} aria-label={'手动复制 '+name+' 的姓名'} onFocus={e=>e.target.select()}/></label>}
  </div>;
}
