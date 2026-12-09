export type Preset = 'month' | 'last' | 'quarter' | 'year' | 'custom';
export const isoDate = (v: string) => /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : v;
export const compactDate = (v: string) => v.replaceAll('-', '');
export const parseDate = (v: string) => new Date(isoDate(v) + 'T12:00:00');
export const dayString = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
export function presetRange(preset: Exclude<Preset, 'custom'>, latest: string) {
  const end = parseDate(latest), year = end.getFullYear(), month = end.getMonth();
  if (preset === 'last') return {from: dayString(new Date(year, month - 1, 1)), to: dayString(new Date(year, month, 0))};
  return {from: dayString(new Date(year, preset === 'month' ? month : preset === 'quarter' ? Math.floor(month / 3) * 3 : 0, 1)), to: latest};
}
export function rangeError(from: string, to: string, latest: string) {
  if (!/^\d{8}$/.test(from) || !/^\d{8}$/.test(to)) return '请选择起止日期';
  const a = Date.parse(isoDate(from) + 'T00:00:00Z'), b = Date.parse(isoDate(to) + 'T00:00:00Z');
  if (!Number.isFinite(a + b) || new Date(a).toISOString().slice(0, 10) !== isoDate(from) || new Date(b).toISOString().slice(0, 10) !== isoDate(to)) return '日期无效';
  if (a > b) return '开始日期不能晚于结束日期';
  if ((b - a) / 86400000 + 1 > 365) return '单次最多获取 365 天，请缩短期间';
  if (to > latest) return '截止日期不能晚于可请求日期';
  return '';
}
