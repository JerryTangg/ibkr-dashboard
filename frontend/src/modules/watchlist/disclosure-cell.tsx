import {ArrowUpRight} from 'lucide-react';
import type {LatestDisclosure} from '@backend/research/types';
import {Button} from '../shared/controls';

export function DisclosureCell({value,retry}:{value?:LatestDisclosure;retry:()=>void}) {
  if(!value)return <span className="wl-disclosure-placeholder" role="status" aria-label="正在读取最近披露">载入中…</span>;
  const material=value.material;
  return <span className="wl-disclosure" title={value.reason}>
    {material?.published ? <><a href={material.url} target="_blank" rel="noopener noreferrer" aria-label={material.published+' '+material.title+'，'+material.source+'，在新标签页打开'}>
      <span>{material.published}</span><small>{value.label||(value.kind==='report'?'定期财务报告':'业绩公告')}</small><ArrowUpRight size={12}/></a>
      {value.stale&&<small className="wl-disclosure-stale">上次已核实 <Button variant="bare" size="small" onClick={retry}>重试</Button></small>}</> :
      value.status==='error'?<Button className="wl-disclosure-retry" variant="bare" size="small" onClick={retry}>披露读取失败 · 重试</Button>:
        <span className="wl-disclosure-empty"><span>最近披露 · </span>暂未收录</span>}
  </span>;
}
