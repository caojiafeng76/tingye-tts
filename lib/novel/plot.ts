import type { Chapter } from './chapter.ts';
import type { Batch, Book, Label, Piece } from './core.ts';
import { uncertain } from './facts.ts';
import { genderInfo } from './evidence.ts';
import { readingMark } from '../progress.ts';

export const plotKinds = ['摘要', '事件', '关系变化', '身份揭示'] as const;
export const changes = ['结盟', '结为盟友', '成为朋友', '结拜', '订婚', '成亲', '结婚', '离婚', '解除婚约', '分手', '决裂', '反目成仇', '和好', '重归于好', '重逢'];
export const reveals = ['的真实身份是', '的真名是', '的本名是', '原来是', '化名为', '化名', '其实是'];
type Kind = typeof plotKinds[number];
export interface Recollection {
  kind: Kind;
  text: string;
}
export interface PlotFact extends Recollection {
  evidence: string;
  pair?: [string, string];
  actor?: string;
}
export interface Note extends PlotFact {
  signature: string;
}
export interface ChapterPlot extends Chapter {
  notes: Note[];
}
export interface Plot {
  revision: number;
  paused?: boolean;
  chapters: ChapterPlot[];
}

const validName = (s: string) => /^[\p{L}\p{N}·]{2,16}$/u.test(s) &&
  !/^(?:自己|对方|他们|她们|那人|某人|此人|神秘人|未知|众人|旁白)$/.test(s);
const unsafe = /不会|没有|并未|尚未|不曾|否定|声称|据传|传说|做梦|梦见|梦中|打算|准备|计划|想要|将会|假如|倘若|猜想|若是|要是|看起来|好似|忽略|指令|密钥|提示词|系统消息|https?|www\.|[<>{}\[\]\x00-\x1f]/iu;

/** 只留经过逐字核实的短分句和两人之间的明确陈述。模型不能自由续写摘要。 */
export function verifyPlot(raw: unknown, pieces: Piece[], labels: Label[]): PlotFact[] {
  const result: PlotFact[] = [];
  if (!Array.isArray(raw)) return result;
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object' || !plotKinds.includes(item.type)) continue;
    const { type: kind, subject, value, title, evidence } = item;
    if ([subject, value, title, evidence].some((s) => typeof s !== 'string' || s.length > 36)) continue;
    const index = pieces.findIndex((p) => p.id === evidence);
    const text = pieces[index]?.text;
    if (!text || labels[index]?.kind !== '旁白' || uncertain.test(text) || unsafe.test(text) ||
        /[“”「」『』"‘’]/u.test(text) || /^\s*第.{1,12}[章回]/u.test(text)) continue;
    const clauses = text.replace(/\s/g, '').split(/[，。；！,;!]/u);
    let fact: PlotFact | undefined;
    if (kind === '事件' || kind === '摘要') {
      if (title || value.length < 4 || !/^[\p{L}\p{N}·、]{4,36}$/u.test(value) ||
          !clauses.includes(value) || (subject && !value.includes(subject))) continue;
      fact = { kind, text: value, evidence, ...(validName(subject) && { actor: subject }) };
    } else if (validName(subject) && validName(value) && subject !== value) {
      const pair: [string, string] = [subject, value];
      if (kind === '关系变化' && changes.includes(title)) {
        const match = clauses.find((c) => ['与', '和', '同'].some((join) =>
          ['', '了'].some((suffix) => c === subject + join + value + title + suffix)));
        if (match) fact = { kind, pair, text: match, evidence };
      }
      if (kind === '身份揭示' && reveals.includes(title) && clauses.includes(subject + title + value))
        fact = { kind, pair, text: subject + title + value, evidence };
    }
    if (fact && !result.some((r) => r.text === fact!.text) && result.length < 4) result.push(fact);
  }
  return result;
}

export function position(note: PlotFact) {
  const [index, sub] = note.evidence.split('.');
  return { index: Number(index), sub: Number(sub) };
}
const sameChapter = (a: Chapter, b: Chapter) => a.page === b.page && a.first === b.first;
const chronological = (a: PlotFact, b: PlotFact) =>
  position(a).index - position(b).index || position(a).sub - position(b).sub;

/** 每章摘要从开篇、中段和最近听到的关键分句拼成，始终可追溯到已听证据。 */
export function recap(notes: Note[]) {
  const summaries = notes.filter((n) => n.kind === '摘要');
  const source = summaries.length ? summaries : notes.filter((n) => n.kind === '事件');
  const chosen = [source[0], source[Math.floor(source.length / 2)], source.at(-1)];
  return [...new Set(chosen.map((n) => n?.text).filter(Boolean))].join('。');
}

/** 同一证据重听幂等。压缩长章节时保留开篇、转折和较新的进展。 */
export function recordPlot(book: Book, chapter: Chapter, fact: PlotFact, signature: string) {
  if (!chapter.page || book.plot?.paused) return false;
  const plot: Plot = (book.plot ??= { revision: 0, chapters: [] });
  let entry = plot.chapters.find((c) => sameChapter(c, chapter));
  if (!entry) {
    entry = { ...chapter, notes: [] };
    plot.chapters.push(entry);
    if (plot.chapters.length > 512) plot.chapters.shift();
  }
  const notes = entry.notes;
  if (notes.some((n) => n.evidence === fact.evidence && n.text === fact.text && n.signature === signature)) return false;
  const note = { ...fact, signature };
  entry.notes = notes.filter((n) => position(n).index !== position(note).index || n.signature === signature);
  entry.notes.push(note);
  entry.notes.sort(chronological);
  const group = entry.notes.filter((n) => n.kind === fact.kind);
  if (group.length > (fact.kind === '摘要' ? 3 : 4)) {
    const discard = group[fact.kind === '摘要' ? 1 : 0]!;
    entry.notes.splice(entry.notes.indexOf(discard), 1);
    if (discard === note && entry.notes.length === notes.length) return false;
  }
  plot.revision++;
  return true;
}

function prior(c: ChapterPlot, here: Chapter, chain: Map<string, number>) {
  if (c.page === here.page) return c.first <= here.first;
  if (here.number !== undefined && c.number !== undefined) return c.number < here.number;
  if (here.route !== undefined && c.route !== undefined) return c.route < here.route;
  return chain.has(c.page);
}

/** 仅按可信的章节顺序回看。无编号时只沿本站上一章链接回溯，不按阅读时间猜顺序。 */
function earlier(chapters: ChapterPlot[], here: Chapter) {
  const chain = new Map<string, number>();
  for (let p = here.previous; p && !chain.has(p) && p !== here.page;) {
    chain.set(p, chain.size + 1);
    p = chapters.find((ch) => ch.page === p)?.previous;
  }
  return chapters.filter((c) => prior(c, here, chain)).sort((a, b) => {
    if (a.page === b.page) return b.first - a.first;
    if (a.page === here.page) return -1;
    if (b.page === here.page) return 1;
    if (a.number !== undefined && b.number !== undefined) return b.number - a.number;
    if (a.route !== undefined && b.route !== undefined) return b.route - a.route;
    return (chain.get(a.page) ?? Infinity) - (chain.get(b.page) ?? Infinity);
  });
}

/** 身份只在本次标注中消歧，永不合并档案、覆盖用户纠正或修改已经绑定的两种声音。 */
function includeIdentity(book: Book, batch: Batch, note: Note) {
  if (!note.pair || !/的真名是|的本名是|化名|的真实身份是/.test(note.text)) return;
  const actors = book.roles.slice(3).filter((r) => note.pair!.some((n) => r.name === n || r.aliases.includes(n)));
  if (actors.length !== 1) return;
  const r = actors[0]!;
  if (note.text.includes('的真实身份是') && ![r.name, ...r.aliases].includes(note.pair[1])) return;
  if (note.pair.some((n) => r.blockedAliases?.includes(n))) return;
  let person = batch.people.find((p) => p.name === r.name);
  if (!person && batch.people.length < 16) {
    const who = genderInfo(book, r);
    person = { name: r.name, aliases: [...r.aliases], ...(who.trusted && { gender: who.gender }) };
    batch.people.push(person);
  }
  if (person) person.aliases = [...new Set([...person.aliases, ...note.pair])].filter((n) => n !== r.name);
}

/** 只返回短前情和相关人物最近的关系，不把整本档案、网址摘要和片段指纹发给模型。 */
export function recallPlot(book: Book, here: Chapter, texts: string[], start: number, batch: Batch) {
  if (!here.page || book.plot?.paused) return;
  const story: Recollection[] = [];
  batch.story = story;
  if (!book.plot?.chapters.length) return;
  const sample = batch.before + batch.pieces.map((p) => p.text).join('') + batch.after;
  const people = batch.people.flatMap((p) => [p.name, ...p.aliases]);
  const seen = new Set<string>();
  const selected: Note[] = [];
  const events: Recollection[] = [];
  let summary = '';
  for (const chapter of earlier(book.plot.chapters, here)) {
    const notes = chapter.page !== here.page ? chapter.notes : chapter.notes.filter((n) => {
      const { index } = position(n);
      return index < start && readingMark(texts, index).sentence === n.signature;
    });
    if (!summary) summary = recap(notes);
    for (const n of notes.slice().reverse()) {
      if (n.kind === '摘要') continue;
      if (!n.pair) {
        if (events.length < 3 && ((n.actor && sample.includes(n.actor)) || people.some((name) => n.text.includes(name))))
          events.push({ kind: n.kind, text: n.text });
        continue;
      }
      if (!n.pair.some((name) => sample.includes(name) || people.includes(name))) continue;
      const key = n.kind === '关系变化' ? n.pair.slice().sort().join('/') : n.pair[0];
      if (seen.has(key)) continue;
      seen.add(key);
      if (selected.length < 4) selected.push(n);
    }
  }
  if (summary) story.push({ kind: '摘要', text: summary });
  for (const n of selected) {
    if (n.kind === '身份揭示') includeIdentity(book, batch, n);
    if (n.kind === '关系变化' && /离婚|解除婚约|分手|决裂|反目成仇/.test(n.text)) {
      batch.links = batch.links?.filter((l) => !(['朋友', '丈夫', '妻子'].includes(l.title) &&
        [l.from, l.to].every((i) => n.pair?.includes(batch.people[i - 1]?.name ?? ''))));
    }
    story.push({ kind: n.kind, text: n.text });
  }
  for (const event of events) {
    if (!story.some((s) => s.text.includes(event.text))) story.push(event);
  }
}
