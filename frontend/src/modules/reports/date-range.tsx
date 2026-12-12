import {useEffect, useState} from 'react';
import {Popover} from '@base-ui/react/popover';
import {DayPicker, type DateRange} from 'react-day-picker';
import {zhCN} from 'react-day-picker/locale';
import {CalendarDays} from 'lucide-react';
import {Button, TextInput, SegmentedControl} from '../shared/controls';
import {date} from '../shared/ui';
import {isoDate, compactDate, parseDate, dayString, presetRange, type Preset} from './dates';
import type {ReportRange} from '@backend/reports';
import 'react-day-picker/style.css';

export function ReportDateRange({value, onChange, latest, busy, onSubmit, initialPreset = 'last'}: {value: ReportRange; onChange: (v: ReportRange) => void; latest: string; busy: boolean; onSubmit: () => void; initialPreset?: Preset}) {
  const [preset, setPreset] = useState<Preset>(initialPreset);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>();
  useEffect(() => {
    if (!latest || preset === 'custom') return;
    const expected = presetRange(preset, latest);
    if (value.from !== expected.from || value.to !== expected.to) setPreset('custom');
  }, [value.from, value.to, latest, preset]);
  function edit(key: 'from' | 'to', v: string) {setPreset('custom'); onChange({...value, [key]: compactDate(v)});}
  return <div className="report-date-toolbar">
    <SegmentedControl label="报表时间预设" value={preset} onValueChange={p => {setPreset(p); if (p !== 'custom') onChange(presetRange(p, latest));}}
      options={[{value: 'month', label: '本月'}, {value: 'last', label: '上月'}, {value: 'quarter', label: '本季度'}, {value: 'year', label: '今年'}, {value: 'custom', label: '自定义'}]}/>
    <div className="report-date-fields"><label className="sr-only" htmlFor="report-from">开始日期</label><TextInput id="report-from" aria-label="开始日期" type="date" max={isoDate(latest)} value={isoDate(value.from)} onValueChange={v => edit('from', v)} onInput={e => edit('from', e.currentTarget.value)}/>
      <span aria-hidden="true">—</span><label className="sr-only" htmlFor="report-to">结束日期</label><TextInput id="report-to" aria-label="结束日期" type="date" max={isoDate(latest)} value={isoDate(value.to)} onValueChange={v => edit('to', v)} onInput={e => edit('to', e.currentTarget.value)}/>
      <Popover.Root open={open} onOpenChange={v => {setOpen(v); if (v) setDraft({from: parseDate(value.from), to: parseDate(value.to)});}}>
        <Popover.Trigger render={<Button size="icon" aria-label="打开日期范围日历"/>}><CalendarDays size={17}/></Popover.Trigger>
        <Popover.Portal><Popover.Positioner sideOffset={8} align="end" collisionPadding={12} className="report-calendar-positioner"><Popover.Popup className="report-calendar">
          <Popover.Title className="sr-only">选择报表日期范围</Popover.Title>
          <DayPicker mode="range" locale={zhCN} weekStartsOn={1} selected={draft} onSelect={setDraft} defaultMonth={parseDate(value.from)} disabled={{after: parseDate(latest)}}/>
          <div className="report-calendar-footer"><span>{draft?.from && draft.to ? `${date(dayString(draft.from))} — ${date(dayString(draft.to))}` : '请选择起止日期'}</span><Button disabled={!draft?.from || !draft.to} onClick={() => {if (draft?.from && draft.to) {onChange({from: dayString(draft.from), to: dayString(draft.to)}); setPreset('custom'); setOpen(false);}}}>应用</Button></div>
        </Popover.Popup></Popover.Positioner></Popover.Portal>
      </Popover.Root>
    </div>
    <Button variant="primary" disabled={busy} onClick={onSubmit}>{busy ? '正在获取…' : '获取报表'}</Button>
  </div>;
}
