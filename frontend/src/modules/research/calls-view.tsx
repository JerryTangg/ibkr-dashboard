import {useEffect, useRef} from 'react';
import {ArrowLeft, CalendarDays, ChevronDown} from 'lucide-react';
import type {FinancialPeriod, PeriodMaterials, Research} from '@backend/research/types';
import {Button} from '../shared/controls';
import {Directories, MaterialRows, MeetingIcon, SourceLink} from './materials';
import {modeNames, type Selection} from './model';

export function CallsView({data,selection,change,materials,loading}: {
  data:Research;selection:Selection;change:(next:Partial<Selection>)=>void;materials:PeriodMaterials|null;loading:boolean;
}) {
  const periods=[...data.periods].filter(p=>p.mode===selection.mode).reverse();
  const selected=periods.find(p=>p.end===selection.selected)||periods[0];
  const index=useRef<HTMLDivElement>(null);
  useEffect(()=>{index.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});},[selected?.end]);
  function choose(p:FinancialPeriod) {change({selected:p.end,end:p.end});}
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
            {meeting.time&&<> · <CalendarDays size={14}/>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'}).format(new Date(meeting.time))} 北京时间</>}</p>
          <MaterialRows items={meeting.materials}/>
          {meeting.excerpt&&<section className="research-excerpt"><h3>管理层发言摘录</h3><p className="research-note">{meeting.excerpt.speaker} · 英文原文节选</p>
            <blockquote>{meeting.excerpt.text}</blockquote><SourceLink item={{title:'阅读完整发言',url:meeting.excerpt.url,source:'微软投资者关系'}}/></section>}
          {!!meeting.questions?.length&&<section className="research-questions"><h3>分析师问答</h3>
            {meeting.questions.map(q=><SourceLink key={q.speaker} item={{title:'查看 '+q.speaker+' 的提问',url:q.url,source:'微软投资者关系'}}/>)}
            <p className="research-note">打开官方完整文字稿后，可按分析师姓名查找。</p></section>}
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
