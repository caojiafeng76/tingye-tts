import { pageKey } from '../progress.ts';

/** 优先信任专用书名字段。普通网页标题必须有明确的章节标记。 */
export function novelTitle(metadata: string | undefined, title: string, heading = '') {
  const clean = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/^《(.+)》$/, '$1');
  const explicit = clean(metadata ?? '');
  if (explicit && explicit.length <= 120) return explicit;
  const text = title.slice(0, 300).normalize('NFKC').trim();
  const marker = /第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[章回节]/u;
  const chapter = marker.exec(text);
  if (!chapter && !marker.test(heading)) return;
  const quoted = text.match(/《([^《》]+)》/u)?.[1];
  const parts = text.split(/\s*[_|—–-]\s*/u);
  const prefix = chapter ? text.slice(0, chapter.index).replace(/[\s_|—–·-]+$/u, '') : '';
  // 章名在前时需同时有书名和站名，避免把站名当成整站通用的书名。
  const suffix = chapter?.index === 0 && parts.length >= 3 ? parts[1] : undefined;
  const name = clean(prefix || suffix || quoted || '');
  if (name && name.length <= 120 && !/^(正文|章节目录|目录|最新章节|第.+卷)$/.test(name)) return name;
}

/** 首项始终是页面指纹，供进度和剧情定位使用。书名指纹独立于可改名的存档。 */
export async function identity(href: string, directory?: string, title?: string) {
  const url = new URL(href);
  const page = await pageKey(href);
  const keys = [page];
  const book = url.searchParams.get('book_id') || url.searchParams.get('bookId');
  const path = url.pathname.match(
    /^(.+?\/(?:books?|novels?|read)\/[^/]+|\/(?:books?|novels?|read)\/[^/]+)\/(?:chapters?\/)?[^/]+\/?$/i,
  );
  if (book) keys.push(await pageKey(url.origin + '/?book_id=' + encodeURIComponent(book)));
  else if (path && !/^#(?:\/|!)/.test(url.hash)) keys.push(await pageKey(url.origin + path[1] + '/'));
  else if (directory) {
    const dir = new URL(directory, url);
    if (
      dir.origin === url.origin &&
      dir.pathname !== '/' &&
      dir.href !== href &&
      /\/(?:books?|novels?|read|catalog)\/[^/]+/i.test(dir.pathname)
    )
      keys.push(await pageKey(dir.href));
  }
  if (title && url.hostname) {
    const bookName = new URL('https://' + url.hostname);
    bookName.searchParams.set('novel', title);
    keys.push('name:' + await pageKey(bookName.href));
  }
  return [...new Set(keys)];
}

export interface Binding {
  source?: string;
  title?: string;
  page?: string;
  enabled: boolean;
}

export function bindingFor(keys: string[]): Binding {
  const source = keys.slice(1).find(k => !k.startsWith('name:'));
  const title = keys.find(k => k.startsWith('name:'));
  return { source, title, page: source || title ? undefined : keys[0], enabled: true };
}
