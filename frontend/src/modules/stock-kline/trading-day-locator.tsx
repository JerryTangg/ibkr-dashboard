import {Popover} from '@base-ui/react/popover';
import {CalendarDays, Check, ChevronDown} from 'lucide-react';
import {Button} from '../shared/controls';
import {localTime} from './model';
import {shortTradingDate, type LoadedTradingDay} from './trading-days';

export type OlderHistory = {label: string; disabled: boolean; status: string; load: () => void};

const weekday = new Intl.DateTimeFormat('zh-CN', {timeZone: 'UTC', weekday: 'short'});

export function TradingDayLocator({days, selectedDate, interval, zone, zoneName, open, setOpen, onSelect, older}: {
  days: LoadedTradingDay[];
  selectedDate?: string;
  interval: string;
  zone: string;
  zoneName: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  onSelect: (day: LoadedTradingDay) => void;
  older: OlderHistory;
}) {
  const spansYears = days[0]?.date.slice(0, 4) !== days.at(-1)?.date.slice(0, 4);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger render={<Button variant="ghost" className="kline-tool"/>}>
      <CalendarDays size={17} aria-hidden="true"/>定位交易日<ChevronDown size={14} aria-hidden="true"/>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner align="end" sideOffset={7} collisionPadding={10} className="kline-day-positioner">
        <Popover.Popup className="kline-day-popup">
          <header>
            <Popover.Title>已载入交易日</Popover.Title>
            <Popover.Description>{interval} · {zoneName} · 首末柱起点</Popover.Description>
          </header>
          <div className="kline-day-list">
            {days.map(day => <Popover.Close key={day.date} render={<Button variant="bare" className="kline-day-row"/>}
              aria-current={day.date === selectedDate ? 'date' : undefined} onClick={() => onSelect(day)}>
              <span><time dateTime={day.date}>{spansYears && day.date.slice(0, 4) + '年'}{shortTradingDate(day.date)}</time> {weekday.format(new Date(day.date + 'T12:00:00Z'))}</span>
              <small>{localTime(day.first.periodStart, zone).slice(0, 5)}–{localTime(day.last.periodStart, zone).slice(0, 5)}</small>
              {day.date === selectedDate && <Check size={16} aria-hidden="true"/>}
            </Popover.Close>)}
            {!days.length && <p>当前周期暂无已加载交易日。</p>}
          </div>
          <footer>
            <Button variant="bare" aria-disabled={older.disabled} onClick={older.load}>{older.label}</Button>
            <p role="status">{older.status || '列表仅显示已有真实柱的日期。'}</p>
          </footer>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
