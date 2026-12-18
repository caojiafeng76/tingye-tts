/** 书签只保存句序和相邻句子的指纹，避免把正文写入本地存储。 */
export interface ReadingMark {
  index: number;
  sentence: string;
  before: string;
  after: string;
}

export interface ProgressUpdate {
  key: string;
  mark: ReadingMark | null;
}

export async function pageKey(url: string): Promise<string> {
  const page = new URL(url);
  // 忽略文内锚点，保留使用 #/ 或 #! 的单页应用路由。
  if (!/^#(?:\/|!)/.test(page.hash)) page.hash = '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(page.href));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}

// 内容变化时可能要搜索整篇文章，使用同步指纹避免逐句等待异步摘要。
function fingerprint(text: string | undefined): string {
  if (!text) return '';
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}-${(hash >>> 0).toString(36)}`;
}

export function readingMark(texts: string[], index: number): ReadingMark {
  return {
    index,
    sentence: fingerprint(texts[index]),
    before: fingerprint(texts[index - 1]),
    after: fingerprint(texts[index + 1]),
  };
}

/** 优先验证原位置。增删段落后用上下文定位，无法确认时沿用页面起点。 */
export function resumeIndex(texts: string[], mark: ReadingMark): number | undefined {
  if (!mark.sentence || !Number.isInteger(mark.index) || mark.index < 0) return;
  const original = readingMark(texts, mark.index);
  if (original.sentence === mark.sentence && original.before === mark.before && original.after === mark.after) {
    return mark.index;
  }

  let candidate: number | undefined;
  let best = -1;
  for (let i = 0; i < texts.length; i++) {
    if (fingerprint(texts[i]) !== mark.sentence) continue;
    const score = Number(!!mark.before && fingerprint(texts[i - 1]) === mark.before)
      + Number(!!mark.after && fingerprint(texts[i + 1]) === mark.after);
    if (score > best) {
      candidate = i;
      best = score;
    } else if (score === best) {
      candidate = undefined;
    }
  }
  return candidate;
}
