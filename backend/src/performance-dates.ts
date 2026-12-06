export function calendarDay(date: string) {
  if (!/^\d{8}$/.test(date)) throw Error('收益日期无效');
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const time = Date.parse(iso + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== iso) throw Error('收益日期无效');
  return time / 86400000;
}
export const dateAt = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
export function monthsAgo(date: string, months: number) {
  calendarDay(date);
  const year = Number(date.slice(0, 4)), month = Number(date.slice(4, 6)) - 1 - months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(Number(date.slice(6)), last))).toISOString().slice(0, 10).replaceAll('-', '');
}
