export interface Sentence {
  text: string;
  range: Range;
  paragraph?: number;
}

/** 要朗读的一段文本：某个文本节点的 [start, end) 部分 */
export interface TextPiece {
  node: Text;
  start: number;
  end: number;
  /** 与上一段之间隔着 <br>，需要断句 */
  breakBefore: boolean;
}

const MAX_LEN = 300;
const MIN_LEN = 5;
const HAS_WORD = /[\p{L}\p{N}]/u;
const SOFT_BREAK = /[，,；;：:、\s]/;

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TD', 'TH', 'TR', 'UL',
  'CAPTION', 'TBODY', 'THEAD', 'TFOOT',
]);

function isBlock(el: Element): boolean {
  if (BLOCK_TAGS.has(el.tagName)) return true;
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display;
  return !!display && !/^(inline|contents|ruby)/.test(display);
}

function nearestBlock(node: Node, cache: Map<Element, Element>): Element | null {
  const parent = node.parentElement;
  if (!parent) return null;
  const hit = cache.get(parent);
  if (hit) return hit;
  let el: Element | null = parent;
  while (el && !isBlock(el)) el = el.parentElement;
  const block = el ?? parent;
  cache.set(parent, block);
  return block;
}

function isPreformatted(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest('pre, textarea')) return true;
  const ws = el.ownerDocument.defaultView?.getComputedStyle(el).whiteSpace ?? '';
  return ws.startsWith('pre') || ws === 'break-spaces';
}

/**
 * 按文档顺序收集 root 下被 accept 接受的文本；传入 clip 时只取与该 Range 相交的部分。
 */
export function collectTextPieces(root: Node, accept: (t: Text) => boolean, clip?: Range): TextPiece[] {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const pieces: TextPiece[] = [];
  let pendingBreak = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).tagName === 'BR') pendingBreak = true;
      continue;
    }
    const t = n as Text;
    let start = 0;
    let end = t.data.length;
    if (clip) {
      if (!clip.intersectsNode(t)) continue;
      if (t === clip.startContainer) start = clip.startOffset;
      if (t === clip.endContainer) end = clip.endOffset;
    }
    // 行内元素之间的空格、标点可能独占一个节点，拼接分句后再过滤无文字的句子。
    if (start >= end || !accept(t)) continue;
    pieces.push({ node: t, start, end, breakBefore: pendingBreak });
    pendingBreak = false;
  }
  return pieces;
}

interface Mapped {
  at: number;
  piece: TextPiece;
}

function sentenceSegmenter(locale?: string): Intl.Segmenter {
  const lang = locale?.trim().replaceAll('_', '-') || undefined;
  try {
    return new Intl.Segmenter(lang, { granularity: 'sentence' });
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    // 网页的 lang 仍不合法时使用浏览器默认语言。
    return new Intl.Segmenter(undefined, { granularity: 'sentence' });
  }
}

/** 把同一块级元素里的文本拼起来分句，句子不会跨段落 */
export function segmentPieces(pieces: TextPiece[], locale?: string): Sentence[] {
  const segmenter = sentenceSegmenter(locale);
  const blockCache = new Map<Element, Element>();
  const out: Sentence[] = [];

  let group: TextPiece[] = [];
  let groupBlock: Element | null = null;
  let paragraph = 0;
  const flush = () => {
    if (group.length) {
      for (const sentence of segmentGroup(group, segmenter)) {
        sentence.paragraph = paragraph;
        out.push(sentence);
      }
      paragraph++;
    }
    group = [];
  };
  for (const p of pieces) {
    const block = nearestBlock(p.node, blockCache);
    if (block !== groupBlock || p.breakBefore) {
      flush();
      groupBlock = block;
    }
    group.push(p);
  }
  flush();
  return out;
}

function segmentGroup(group: TextPiece[], segmenter: Intl.Segmenter): Sentence[] {
  let str = '';
  const map: Mapped[] = [];
  for (const p of group) {
    // 虚拟换行：<br> 处强制断句，不对应任何节点
    if (p.breakBefore && str) str += '\n';
    map.push({ at: str.length, piece: p });
    const raw = p.node.data.slice(p.start, p.end);
    // 非 pre 文本里的换行只是排版空白，替换成等长空格以保持偏移不变
    str += isPreformatted(p.node.parentElement) ? raw : raw.replace(/[\r\n\t\f]/g, ' ');
  }

  const spans: [number, number][] = [];
  for (const seg of segmenter.segment(str)) {
    for (const span of splitLong(str, seg.index, seg.index + seg.segment.length)) {
      const t = trim(str, span[0], span[1]);
      if (t && HAS_WORD.test(str.slice(t[0], t[1]))) spans.push(t);
    }
  }

  // 太短的句子并入下一句（如“好。”、“第一章”）
  const merged: [number, number][] = [];
  for (const span of spans) {
    const prev = merged[merged.length - 1];
    if (prev && prev[1] - prev[0] < MIN_LEN && span[1] - prev[0] <= MAX_LEN && !str.slice(prev[1], span[0]).includes('\n')) {
      prev[1] = span[1];
    } else {
      merged.push([span[0], span[1]]);
    }
  }

  const doc = group[0]!.node.ownerDocument;
  return merged.map(([s, e]) => {
    const range = doc.createRange();
    const a = locate(map, s, false);
    const b = locate(map, e, true);
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return { text: str.slice(s, e).replace(/\s+/g, ' ').trim(), range };
  });
}

function splitLong(str: string, start: number, end: number): [number, number][] {
  const out: [number, number][] = [];
  while (end - start > MAX_LEN) {
    let cut = -1;
    for (let i = start + MAX_LEN; i > start + MAX_LEN / 2; i--) {
      if (SOFT_BREAK.test(str[i - 1]!)) {
        cut = i;
        break;
      }
    }
    if (cut < 0) cut = start + MAX_LEN;
    if (/[\uD800-\uDBFF]/.test(str[cut - 1]!)) cut--;
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, end]);
  return out;
}

function trim(str: string, s: number, e: number): [number, number] | null {
  while (s < e && /\s/.test(str[s]!)) s++;
  while (e > s && /\s/.test(str[e - 1]!)) e--;
  return s < e ? [s, e] : null;
}

function locate(map: Mapped[], pos: number, isEnd: boolean): { node: Text; offset: number } {
  // 句末位置落在两段交界时取前一段的末尾，句首取后一段的开头
  let m = map[0]!;
  for (const entry of map) {
    if (isEnd ? entry.at < pos : entry.at <= pos) m = entry;
    else break;
  }
  const { piece } = m;
  const offset = Math.min(piece.start + Math.max(0, pos - m.at), piece.end);
  return { node: piece.node, offset };
}
