import {cleanText, publicUrl} from '../research/upstream';
import {sha256} from '../storage/hash';
import {issuers, releaseWindow, validDate, type SupportedTicker} from './domain';
import type {EarningsSchedule, Release} from './types';

const months = 'January February March April May June July August September October November December'.split(' ');
const datePattern = '(?:' + months.join('|') + ')\\s+\\d{1,2},?\\s+\\d{4}';
function englishDate(value: string) {
  const match = new RegExp('(' + months.join('|') + ')\\s+(\\d{1,2}),?\\s+(\\d{4})', 'i').exec(value);
  if (!match) return null;
  const date = match[3] + '-' + String(months.findIndex(m => m.toLowerCase() === match[1].toLowerCase()) + 1).padStart(2, '0') + '-' + match[2].padStart(2, '0');
  return validDate(date) ? date : null;
}
function text(html: string) {
  return cleanText(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '))
    .replace(/&[rl]squo;|&#8217;/g, "'").replace(/&#(?:160|xA0);/gi, ' ');
}
const hosts: Record<SupportedTicker, string[]> = {
  MSFT: ['www.microsoft.com', 'news.microsoft.com'], PDD: ['investor.pddholdings.com'],
  NVDA: ['nvidianews.nvidia.com', 'investor.nvidia.com'],
};
export function officialUrl(ticker: SupportedTicker, value: string, base?: string) {
  const url = publicUrl(value, base);
  return url && hosts[ticker].includes(new URL(url).hostname) && !new URL(url).port ? url : null;
}
export async function officialText(ticker: SupportedTicker, initial: string) {
  let url: string | null = officialUrl(ticker, initial);
  for (let i = 0; url && i < 4; i++) {
    const response = await fetch(url, {redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: {'User-Agent': 'Fomo personal issuer research dashboard'}});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location'); url = next ? officialUrl(ticker, next, url) : null; continue;
    }
    if (!response.ok) throw Error('SOURCE_HTTP_' + response.status);
    // Bound bytes while streaming; a declared or decoded oversized document is not accepted.
    if (Number(response.headers.get('content-length')) > 2 * 1024 * 1024) throw Error('SOURCE_TOO_LARGE');
    const reader = response.body?.getReader(); if (!reader) throw Error('SOURCE_EMPTY');
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 2 * 1024 * 1024) {await reader.cancel(); throw Error('SOURCE_TOO_LARGE');}
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.length;}
    return {html: new TextDecoder().decode(bytes), url};
  }
  throw Error('SOURCE_REDIRECT_REJECTED');
}

type Notice = {status: 'confirmed' | 'cancelled' | 'pending'; event: Release | null; source: Release['source']};
// Parse only company-authored pre-announcements. Historical results, fiscal
// period ends, estimates and conference-call-only notices never create a release.
export async function parseNotice(ticker: SupportedTicker, html: string, url: string): Promise<Notice | null> {
  if (!officialUrl(ticker, url)) return null;
  const company = ticker === 'PDD' ? /PDD Holdings|Pinduoduo/i : ticker === 'MSFT' ? /Microsoft/i : /NVIDIA/i;
  // PDD has a site-level 'News Release' H1 before the actual announcement H1.
  const heading = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].find(match => company.test(text(match[1])));
  const title = text(heading?.[1] || ''), body = text(html.slice(heading?.index || 0));
  if (!company.test(title) || /estimated|tentative|expected/i.test(title) || !/financial|earnings/i.test(title) ||
    !/to report|sets conference call|release date|to announce|reschedul|postpon|cancel/i.test(title)) return null;
  const dateMeta = /<meta\b[^>]*(?:property|name)=["'](?:article:published_time|date|datePublished)["'][^>]*content=["']([^"']+)/i.exec(html)?.[1] ||
    /<time\b[^>]*datetime=["']([^"']+)/i.exec(html)?.[1];
  const published = dateMeta && validDate(dateMeta.slice(0, 10)) ? dateMeta.slice(0, 10) :
    englishDate(body.slice(Math.max(0, body.indexOf(title) + title.length), body.indexOf(title) + title.length + 250));
  if (!published) return null; // Required for ordering revised announcements.
  const source = {title, url, published, evidence: '', hash: await sha256(new TextEncoder().encode(html))};
  const revision = /(?:rescheduled|postponed)[\s\S]{0,180}?(?:financial results|earnings release)[\s\S]{0,80}?\b(?:to|until)\s+(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*)?/i.exec(body);
  const revisedDateText = revision && new RegExp('^' + datePattern, 'i').exec(body.slice(revision.index + revision[0].length))?.[0];
  const revisedDate = revisedDateText && englishDate(revisedDateText);
  if (revisedDate && revisedDate >= published) {
    source.evidence = revision![0] + revisedDateText;
    return {status: 'confirmed', source, event: {date: revisedDate, time: null, timeZone: 'America/New_York', session: 'unspecified', source}};
  }
  if (/(?:has|have|will|is)\s+(?:been\s+)?(?:cancel(?:led|ed)|postpon(?:ed|ing))[^.]{0,160}(?:financial results|earnings release)|(?:financial results|earnings release)[^.]{0,160}(?:cancelled|canceled|postponed)/i.test(body)) {
    return {status: 'cancelled', event: null, source: {...source, evidence: '公司公告取消或推迟发布；新日期尚未确认。'}};
  }
  if (/(?:release date|publication date|earnings date)[^.]{0,100}(?:to be (?:announced|confirmed|determined)|not yet (?:announced|confirmed))/i.test(body))
    return {status: 'pending', event: null, source: {...source, evidence: '公司公告尚未确认财报发布日期。'}};
  if (ticker === 'NVDA') {
    const call = /will host a conference call on\s+([\s\S]{0,160}?)\s+at\s/i.exec(body);
    const release = /results are publicly announced at\s+(approximately\s+)?(\d{1,2})(?::(\d{2}))?\s*p\.?m\.?\s*PT/i.exec(body);
    // This explicit link to a same-day results release is required. The call
    // time itself is intentionally ignored (normally 14:00 PT).
    if (!call || !release || !/Ahead of the call/i.test(body)) return null;
    const callDate = englishDate(call[1]) || englishDate(call[1].replace(/,?\s*$/, '') + ', ' + published.slice(0, 4));
    if (!callDate || callDate < published) return null;
    source.evidence = call[0] + ' … ' + release[0];
    const time = String(Number(release[2]) % 12 + 12).padStart(2, '0') + ':' + (release[3] || '00');
    return {status: 'confirmed', source, event: {date: callDate, time, approximate: !!release[1],
      timeZone: 'America/Los_Angeles', session: Number(release[2]) >= 1 ? 'after_close' : 'unspecified', source}};
  }
  const clause = /(?:will|plans to)\s+(?:now\s+)?(?:report|release|publish|announce)\s+([\s\S]{0,1000}?)(?=The Company.{0,30}(?:management|conference)|The conference|About |For (?:investor|more)|$)/i.exec(body);
  if (!clause || !/financial results/i.test(clause[0]) || /estimated|tentative|expects to|expected to/i.test(clause[0])) return null;
  const releaseText = clause[0].split(/(?:conference call|webcast)/i)[0];
  const dates = [...releaseText.matchAll(new RegExp(datePattern, 'gi'))];
  // The release date must be introduced by 'on', following any 'quarter ended' date.
  const dateMatch = dates.at(-1), before = dateMatch && releaseText.slice(0, dateMatch.index);
  if (!dateMatch || !/\bon\s+(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*)?$/i.test(before!)) return null;
  const date = englishDate(dateMatch[0]); if (!date || date < published) return null;
  source.evidence = releaseText.slice(0, dateMatch.index! + dateMatch[0].length);
  const session = /before (?:U\.?S\.? markets? open|the (?:market )?open)/i.test(releaseText) ? 'before_open' :
    /after (?:U\.?S\.? markets? close|the close of the market|(?:the )?market close)/i.test(releaseText) ? 'after_close' : 'unspecified';
  return {status: 'confirmed', source, event: {date, time: null, timeZone: 'America/New_York', session, source}};
}

export async function fetchSchedule(ticker: SupportedTicker, now = Date.now()): Promise<EarningsSchedule> {
  const config = issuers[ticker], checkedAt = new Date(now).toISOString();
  const base = {issuer: config.id, company: config.company, checkedAt, attemptedAt: checkedAt, directory: config.directory};
  const {html} = await officialText(ticker, config.directory);
  const body = text(html);
  if (!new RegExp(ticker === 'PDD' ? 'PDD Holdings' : ticker === 'MSFT' ? 'Microsoft' : 'NVIDIA', 'i').test(body)) throw Error('SOURCE_IDENTITY_MISMATCH');
  if (ticker === 'MSFT' && /The next earnings release will be announced soon/i.test(body))
    return {...base, status: 'pending', event: null, reason: '公司官网表示下一次财报日期尚待公布。'};
  const links = [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap(match => {
    const url = officialUrl(ticker, match[1], config.directory), label = text(match[2]);
    if (!url || !/financial.results|earnings/i.test(url + ' ' + label) || !/to.report|sets.conference.call|release.date|to.announce|reschedul|postpon|cancel/i.test(url + ' ' + label)) return [];
    return [url];
  });
  const urls = [...new Set(links)].slice(0, 4);
  if (!urls.length) {
    // Unrecognized page structure is a source failure, never evidence of no event.
    throw Error('SOURCE_SCHEDULE_NOT_FOUND');
  }
  const notices: Notice[] = [];
  for (let i = 0; i < urls.length; i += 2) {
    const results = await Promise.all(urls.slice(i, i + 2).map(async url => {
      const page = await officialText(ticker, url);
      const notice = await parseNotice(ticker, page.html, page.url);
      if (!notice) throw Error('SOURCE_NOTICE_UNRECOGNIZED');
      return notice;
    }));
    notices.push(...results);
  }
  const latest = notices.sort((a, b) => b.source.published!.localeCompare(a.source.published!))[0];
  // Conflicting same-day updates cannot be reliably ordered from date-only metadata.
  if (notices.some(n => n !== latest && n.source.published === latest.source.published &&
    (n.status !== latest.status || n.event?.date !== latest.event?.date || n.event?.time !== latest.event?.time))) throw Error('SOURCE_NOTICE_CONFLICT');
  if (latest.status === 'cancelled') return {...base, status: 'cancelled', event: null, notice: latest.source, reason: '公司已取消或推迟原定发布；财报日期待确认。'};
  if (latest.status === 'pending') return {...base, status: 'pending', event: null, notice: latest.source, reason: '公司公告尚未确认财报发布日期。'};
  if (releaseWindow(latest.event!)[1] <= now) return {...base, status: 'pending', event: null, lastKnown: latest.event!, reason: '上次公告的发布时间已过，下一次财报日期待确认。'};
  return {...base, status: 'confirmed', event: latest.event, reason: '发布时间已由公司官方公告确认。'};
}
