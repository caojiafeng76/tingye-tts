import { Readability } from '@mozilla/readability';
import { collectTextPieces, segmentPieces, type Sentence } from './segment.ts';

export const TOOLBAR_TAG = 'tingye-tts-toolbar';

const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'button', 'svg', 'math',
  'canvas', 'iframe', 'sup.reference', '[aria-hidden="true"]', '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]', TOOLBAR_TAG,
].join(',');

const CHROME_SELECTOR = 'nav, header, footer, aside, form, [role="navigation"], [role="banner"], [role="contentinfo"]';

function isReadable(t: Text): boolean {
  const el = t.parentElement;
  if (!el || el.closest(SKIP_SELECTOR)) return false;
  return el.checkVisibility?.() ?? true;
}

function locale(doc: Document): string | undefined {
  return doc.documentElement.lang || undefined;
}

/**
 * 用 Readability 找正文：在克隆文档上给每个元素编号，解析结果里留下的编号
 * 映射回真实 DOM，得到“正文元素”集合。不修改页面本身。
 */
export function findArticleElements(doc: Document): Set<Element> | null {
  const clone = doc.cloneNode(true) as Document;
  const live = doc.body?.getElementsByTagName('*');
  const cloned = clone.body?.getElementsByTagName('*');
  if (!live || !cloned || live.length !== cloned.length) return null;
  for (let i = 0; i < cloned.length; i++) cloned[i]!.setAttribute('data-tts-i', String(i));

  let article: ReturnType<Readability<string>['parse']>;
  try {
    article = new Readability(clone, { charThreshold: 200 }).parse();
  } catch {
    return null;
  }
  if (!article?.content || (article.textContent ?? '').trim().length < 140) return null;

  const tpl = doc.createElement('template');
  tpl.innerHTML = article.content;
  const kept = new Set<Element>();
  for (const el of tpl.content.querySelectorAll('[data-tts-i]')) {
    const live_ = live[Number(el.getAttribute('data-tts-i'))];
    if (live_) kept.add(live_);
  }
  if (kept.size === 0) return null;

  // Readability 会把与标题重复的 h1 去掉，朗读时把它补回来
  const h1 = doc.querySelector('h1');
  if (h1 && article.title && !kept.has(h1) && h1.textContent?.trim() && article.title.includes(h1.textContent.trim())) {
    kept.add(h1);
    for (const el of h1.querySelectorAll('*')) kept.add(el);
  }
  return kept;
}

export function extractPage(doc: Document): Sentence[] {
  const kept = findArticleElements(doc);
  if (kept) {
    const pieces = collectTextPieces(doc.body, (t) => kept.has(t.parentElement!) && isReadable(t));
    const sentences = segmentPieces(pieces, locale(doc));
    if (sentences.length > 0) return sentences;
  }
  // 兜底：article / main / body，排除导航、页眉页脚等
  const root = doc.querySelector('article, main, [role="main"]') ?? doc.body;
  const pieces = collectTextPieces(root, (t) => {
    if (!isReadable(t)) return false;
    const chrome = t.parentElement!.closest(CHROME_SELECTOR);
    return !chrome || chrome.contains(root);
  });
  return segmentPieces(pieces, locale(doc));
}

export function extractRange(doc: Document, range: Range): Sentence[] {
  const root = range.commonAncestorContainer;
  const pieces = collectTextPieces(
    root.nodeType === Node.TEXT_NODE ? root.parentNode! : root,
    isReadable,
    range,
  );
  return segmentPieces(pieces, locale(doc));
}

export function currentSelection(doc: Document): Range | null {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.toString().trim()) return null;
  return sel.getRangeAt(0);
}

/** 从选区所在的句子开始；没有选区时从视口里第一句可见的句子开始 */
export function startIndex(sentences: Sentence[], selection: Range | null, win: Window): number {
  if (selection) {
    // 第一个“句末在选区起点之后”的句子
    const i = sentences.findIndex((s) => s.range.compareBoundaryPoints(Range.START_TO_END, selection) > 0);
    if (i >= 0) return i;
  }
  for (let i = 0; i < sentences.length; i++) {
    const r = sentences[i]!.range.getBoundingClientRect();
    if (r.height > 0 && r.bottom > 60 && r.top < win.innerHeight) return i;
  }
  return 0;
}
