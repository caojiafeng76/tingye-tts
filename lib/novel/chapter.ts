import { pageKey } from '../progress.ts';

/** 顺序线索只在本机使用。不同来源的编号不直接比较。 */
export interface ChapterHint {
  number?: number;
  route?: number;
  previous?: string;
}
export interface Chapter extends ChapterHint {
  page: string;
  first: number;
}

function numeral(value: string) {
  if (/^\d{1,7}$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0, part = 0, n = 0;
  for (const c of value.replace(/〇/g, '零').replace(/两/g, '二')) {
    const unit = units[c];
    if (!unit) n = 10 * n + digits.indexOf(c);
    else if (unit === 10000) {
      total += (part + n || 1) * unit;
      part = n = 0;
    } else {
      part += (n || 1) * unit;
      n = 0;
    }
  }
  return total + part + n;
}

export function chapterNumber(heading: string) {
  const match = heading.match(/第\s*(\d{1,7}|[零〇一二三四五六七八九十百千万两]{1,12})\s*[章回]/u);
  if (match) return numeral(match[1]!);
}

export async function chapterHint(href: string, heading: string, previous?: string): Promise<ChapterHint> {
  const url = new URL(href);
  const hint: ChapterHint = {};
  const number = chapterNumber(heading);
  if (number !== undefined) hint.number = number;
  const route = url.pathname.match(/\/(?:books?|novels?|read)\/[^/]+\/(?:chapters?\/)?(\d{1,12})(?:\.html?)?\/?$/i);
  if (route && !/^#(?:\/|!)/.test(url.hash)) hint.route = Number(route[1]);
  if (previous) {
    let prev: URL;
    try {
      prev = new URL(previous, url);
    } catch {
      return hint;
    }
    if (prev.origin === url.origin && prev.href !== url.href) hint.previous = await pageKey(prev.href);
  }
  return hint;
}

/** 合订本页面可能有多个章节。正文中出现的章节标题优先于页面标题。 */
export function chapterIndex(texts: string[], page: string, hint?: ChapterHint) {
  let current: Chapter = { ...hint, page, first: 0 };
  return texts.map((text, i) => {
    if (/^\s*第/u.test(text)) {
      const number = chapterNumber(text.slice(0, 32));
      if (number !== undefined) current = { ...hint, number, page, first: i };
    }
    return current;
  });
}
