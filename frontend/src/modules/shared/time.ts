export const DISPLAY_TIME_ZONE = 'Asia/Shanghai';

export function beijingDate(now: Date | number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: DISPLAY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now).replaceAll('-', '.');
}

export function beijingTime(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: DISPLAY_TIME_ZONE, month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(value));
}

export function reportMonthsAgo(reportDate: string, months: number): string {
  const year = Number(reportDate.slice(0, 4));
  const month = Number(reportDate.slice(4, 6)) - 1 - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(Number(reportDate.slice(6, 8)), lastDay)))
    .toISOString().slice(0, 10).replaceAll('-', '');
}

