import {Popover} from '@base-ui/react/popover';
import {ArrowUpRight} from 'lucide-react';
import type {ContractEarnings, Release} from '@backend/option-earnings/types';
import {useOptionEarnings} from './use-earnings';
import './earnings.css';

function ReleaseTime({event}: {event: Release}) {
  const zone = event.timeZone === 'America/New_York' ? '美东 · America/New_York' : event.timeZone === 'America/Los_Angeles' ? '美西 · America/Los_Angeles' : event.timeZone;
  const session = event.session === 'before_open' ? '美股盘前' : event.session === 'after_close' ? '美股盘后' : '时段未公布';
  return <><p className="earnings-release-time">{event.date.replaceAll('-', '.')} · {session}{event.time && <> · {event.approximate ? '约 ' : ''}{event.time}</>}</p>
    <p className="earnings-zone">{zone}</p></>;
}
function Announcement({source}: {source: Release['source']}) {
  return <a className="earnings-source" href={source.url} target="_blank" rel="noopener noreferrer" title={source.title}>查看公司公告<ArrowUpRight size={15} aria-hidden="true"/></a>;
}
function Evidence({item}: {item: ContractEarnings}) {
  const schedule = item.schedule, source = schedule.event?.source || schedule.notice;
  return <>
    {schedule.event && <ReleaseTime event={schedule.event}/>}
    {item.status !== 'before_expiry' && <p className="earnings-reason">{item.reason}</p>}
    {schedule.lastKnown && !schedule.event && <div className="earnings-last-known"><p>上次公告记录 · 当前未确认</p><ReleaseTime event={schedule.lastKnown}/><Announcement source={schedule.lastKnown.source}/></div>}
    {source && <Announcement source={source}/>}
    {schedule.checkedAt && <p className="earnings-checked">{schedule.status === 'unavailable' ? '上次核对成功于' : '核对于'} {new Date(schedule.checkedAt).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai', hour12: false})} 北京时间</p>}
  </>;
}

export function EarningsMarker({item, error}: {item?: ContractEarnings; error?: string}) {
  if (!item || error || !['before_expiry', 'uncertain'].includes(item.status)) return null;
  const label = item.status === 'before_expiry' ? '到期前有财报' : '财报时间待核对';
  return <span className="earnings-marker" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <Popover.Root>
      <Popover.Trigger className="earnings-trigger" aria-label={`${item.schedule.company}：${label}`}>{label}</Popover.Trigger>
      <Popover.Portal><Popover.Positioner side="bottom" align="center" sideOffset={9} collisionPadding={16} className="options-popover-positioner">
        <Popover.Popup className="earnings-popover" initialFocus={how => how === 'keyboard'}>
          <Popover.Title>{item.schedule.company} 财报</Popover.Title>
          <Evidence item={item}/>
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
  </span>;
}

export function ContractEarningsDetail({snapshotId, conid}: {snapshotId: string; conid: string}) {
  const result = useOptionEarnings(snapshotId, [conid]), item = result.items[conid], error = result.errors[conid];
  return <section className="contract-earnings" aria-label="下一次财报">
    <div className="contract-earnings-heading"><h3>下一次财报</h3><button type="button" onClick={result.reload} disabled={result.loading}>{result.loading ? '核对中…' : '重新核对'}</button></div>
    {error ? <p className="earnings-reason" role="status">{error}</p> : item ? <>
      <p className="earnings-company">{item.schedule.company}</p>
      {!item.schedule.event && <p className="earnings-pending">财报日期待确认</p>}
      <Evidence item={item}/>
      {!item.schedule.event && !item.schedule.notice && item.schedule.directory && <a className="earnings-source" href={item.schedule.directory} target="_blank" rel="noopener noreferrer">查看公司日程<ArrowUpRight size={15}/></a>}
    </> : <p className="earnings-reason" role="status">正在核对公司公告…</p>}
  </section>;
}
