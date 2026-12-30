import {
  batch,
  checkVoice,
  findRole,
  resolveParts,
  split,
  startsScene,
  type Fact,
  type Gender,
  type Label,
  type Novel,
  type Part,
  type Profile,
  type Role,
  type Turn,
} from './core.ts';
import { remember } from './facts.ts';
import { kinGender } from './evidence.ts';
import { continueDialogue, type QuoteState } from './dialogue.ts';
import { chapterIndex, type Chapter } from './chapter.ts';
import { position, recallPlot, recordPlot, type PlotFact } from './plot.ts';
import { readingMark } from '../progress.ts';

/** 预读使用书架副本。只有真实播放事件可以提交独立音色和已经听完的事实。 */
export class Scene {
  private draft: Novel;
  private turns: Turn[] = [];
  private pending = new Map<string, Fact[]>();
  private plotQueue = new Map<string, PlotFact[]>();
  private dialogue = new Set<string>();
  private chapters: Chapter[];
  private heard = new Map<string, string>();
  private profiles = new Map<string, Profile>();
  private genders = new Map<string, Gender>();
  private quotes = new Map<number, QuoteState>();
  constructor(
    private novel: Novel,
    private texts: string[],
    private unavailable?: ReadonlySet<string>,
  ) {
    this.draft = { ...novel, book: structuredClone(novel.book) };
    this.chapters = chapterIndex(texts, novel.page, novel.chapter);
  }
  private previousQuote(index: number) {
    if (index < 1 || this.novel.paragraphs[index] !== this.novel.paragraphs[index - 1] || startsScene(this.texts[index]!))
      return;
    return this.quotes.get(index - 1);
  }
  input(start: number, first: boolean, limit?: number) {
    if (startsScene(this.texts[start]!)) this.turns = [];
    const result = batch(this.texts, this.draft, start, first, this.turns, limit);
    const chapter = this.chapters[start];
    if (chapter) recallPlot(this.novel.book, chapter, this.texts, start, result.input);
    const speaker = this.previousQuote(start)?.speaker;
    if (speaker?.name) result.input.continuation = speaker.name;
    return result;
  }
  /** UI 只能看已确认的档案和当前正在加载的说话人。 */
  roles(part?: Part) {
    const roles = this.novel.book.roles;
    if (!part || findRole(this.novel.book, part.role)) return roles;
    const role = findRole(this.draft.book, part.role);
    return role ? [...roles, { name: role.name, voice: role.voice, aliases: [] }] : roles;
  }
  line(index: number, labels: Label[], notice?: string) {
    const pieces = split(this.texts[index]!, index);
    const result = continueDialogue(pieces, labels, this.previousQuote(index));
    if (result.open) this.quotes.set(index, result.open);
    else this.quotes.delete(index);
    const line = resolveParts(
      this.texts, this.draft, index, pieces, result.labels, notice, this.profiles, this.unavailable, this.genders,
    );
    for (const [i, p] of line.entries()) {
      const l = result.labels[i];
      if (l?.kind === '对白' || (!i && this.previousQuote(index))) this.dialogue.add(p.id);
      const r = findRole(this.draft.book, p.character ?? p.role);
      if ((l?.kind === '对白' || p.notice === '手动指定') && r && this.draft.book.roles.indexOf(r) >= 3) {
        this.turns.push({ name: r.name, listener: l?.listener ?? '', tone: p.tone });
        this.turns = this.turns.slice(-4);
      }
      for (const f of this.pending.get(p.id) ?? []) remember(this.draft.book, f, p.key);
    }
    return line;
  }
  private record(f: PlotFact) {
    if (this.dialogue.has(f.evidence)) return false;
    const { index } = position(f);
    const chapter = this.chapters[index];
    return !!chapter && recordPlot(this.novel.book, chapter, f, readingMark(this.texts, index).sentence);
  }
  stage(facts: Fact[], plot: PlotFact[] = []) {
    let changed = false;
    if (this.novel.page && !this.novel.book.plot?.paused) {
      for (const f of plot) {
        if (this.heard.has(f.evidence)) changed = this.record(f) || changed;
        else this.plotQueue.set(f.evidence, [...(this.plotQueue.get(f.evidence) ?? []), f]);
      }
    }
    for (const f of facts) {
      if (f.type === '特征') this.profiles.set(f.subject, f.value as Profile);
      // 同一批的明示证据可帮助预选声音，但听完证据前不写入正式档案。
      const gender = f.type === '关系' ? kinGender(f.title) : f.type === '性别' ? f.value : undefined;
      if (gender === '男' || gender === '女') {
        const name = f.type === '关系' ? f.value : f.subject;
        const prior = this.genders.get(name);
        this.genders.set(name, prior && prior !== gender ? '未知' : gender);
      }
      if (f.type === '年龄' && !this.profiles.has(f.subject) && f.value !== '中年')
        this.profiles.set(f.subject, f.value === '老年' ? '年长' : '年轻');
      const mark = this.heard.get(f.evidence);
      if (mark) {
        changed = remember(this.novel.book, f, mark) || changed;
        remember(this.draft.book, f, mark);
      } else this.pending.set(f.evidence, [...(this.pending.get(f.evidence) ?? []), f]);
    }
    return changed;
  }
  inherit(old: Scene) {
    this.pending = old.pending;
    this.plotQueue = old.plotQueue;
    this.dialogue = old.dialogue;
    this.heard = old.heard;
    this.profiles = old.profiles;
    this.genders = old.genders;
  }
  /** 重建预取队列时将尚未开始的当前句角色重新放入草稿。 */
  reserve(parts: Part[], old: Scene) {
    // 换声或重新分析时只保留当前句边界，不带入已丢弃的未来对白。
    if (parts.length) {
      const index = Number(parts[0]!.id.split('.')[0]);
      for (const i of [index - 1, index]) {
        const open = old.quotes.get(i);
        if (open) this.quotes.set(i, open);
      }
    }
    for (const p of parts) {
      const role = findRole(old.draft.book, p.role);
      if (role && !findRole(this.draft.book, p.role)) {
        this.draft.book.roles.push({
          name: role.name,
          voice: role.voice,
          roleId: 'r' + this.draft.book.roles.length,
          source: '自动',
          aliases: [],
        });
      }
    }
  }
  start(part: Part) {
    const book = this.novel.book;
    if (part.character && !findRole(book, part.character)) {
      book.roles.push({
        name: part.character,
        aliases: [],
        voice: '',
        source: '自动',
        roleId: 'r' + book.roles.length,
      });
      return true;
    }
    const role = findRole(this.draft.book, part.role);
    if (!role?.voice || role.voice !== part.voice || this.draft.book.roles.indexOf(role) < 3) return false;
    const known = findRole(book, part.role);
    if (known?.voice) return false;
    const saved: Role = known ?? {
      name: part.role, aliases: [], voice: '', source: '自动', roleId: 'r' + book.roles.length,
    };
    saved.voice = part.voice;
    saved.source = '自动';
    if (part.gender === '男' || part.gender === '女') saved.inferredGender = part.gender;
    if (!known) book.roles.push(saved);
    checkVoice(book, saved);
    return true;
  }
  finish(part: Part) {
    this.heard.set(part.id, part.key);
    let changed = false;
    for (const f of this.pending.get(part.id) ?? []) changed = remember(this.novel.book, f, part.key) || changed;
    for (const f of this.plotQueue.get(part.id) ?? []) changed = this.record(f) || changed;
    this.plotQueue.delete(part.id);
    this.pending.delete(part.id);
    return changed;
  }
}
