import { ALL_VOICES, TTS2_RESOURCE, voiceMigration, upgradeVoice } from '../voices.ts';
import { readingMark } from '../progress.ts';
import { genderInfo, voiceGender, voiceLocked, type Age, type KnownGender } from './evidence.ts';
import type { ChapterHint } from './chapter.ts';
import type { Binding } from './identity.ts';
import type { Plot, Recollection } from './plot.ts';

export type Gender = '男' | '女' | '未知';
export const tones = ['自然', '轻声', '急切', '低沉', '愤怒', '悲伤', '喜悦', '疑惑', '紧张'] as const;
export type Tone = (typeof tones)[number];
export type Profile = '年长' | '年轻' | '沉稳' | '活泼' | '温柔';
export interface Role {
  roleId?: string;
  source?: '已有' | '自动' | '手动';
  suggestion?: { voice: string; reason: Profile | '性别' };
  /** gender 仅来自核实的原文。未知表示原文证据相互冲突。 */
  gender?: Gender;
  manualGender?: KnownGender;
  inferredGender?: KnownGender;
  age?: Age;
  profile?: Profile;
  blockedAliases?: string[];
  name: string;
  aliases: string[];
  voice: string;
}
export interface Book {
  plot?: Plot;
  id: string;
  name: string;
  keys: string[];
  /** 一份存档可以供多本书使用。旧版地址关联在确认归属后逐步迁移。 */
  bindings?: Binding[];
  legacyEnabled?: boolean;
  enabled: boolean;
  roles: Role[];
  fixes: Record<string, string>;
  version: number;
  schemaVersion?: number;
  relations?: { from: string; to: string; title: string; mark: string }[];
}
export interface Novel {
  chapter?: ChapterHint;
  book: Book;
  page: string;
  run: string;
  paragraphs: number[];
}
export interface Piece {
  id: string;
  text: string;
}
export interface Turn {
  name: string;
  listener: string;
  tone: Tone;
}
export interface Fact {
  type: '别名' | '关系' | '特征' | '性别' | '年龄';
  subject: string;
  value: string;
  title: string;
  evidence: string;
}
export interface Label {
  listener?: string;
  basis?: string;
  evidence?: string;
  speaker?: number;
  id: string;
  kind: '旁白' | '对白';
  name: string;
  gender: Gender;
  main: boolean;
  tone: Tone;
}
export interface Batch {
  story?: Recollection[];
  continuation?: string;
  turns?: Turn[];
  paragraphs?: number[];
  links?: { from: number; to: number; title: string }[];
  before: string;
  after: string;
  pieces: Piece[];
  people: { name: string; aliases: string[]; gender?: Gender; age?: Age; profile?: Profile }[];
}
export interface Part extends Piece {
  key: string;
  role: string;
  character?: string;
  gender?: Gender;
  reason?: string;
  voice: string;
  tone: Tone;
  instruction?: string;
  notice?: string;
}
export interface Current {
  run: string;
  bookName: string;
  diagnostics?: { elapsedMs: number; pieces: number; result: string }[];
  part?: Part;
  roles: Role[];
  relations?: Book['relations'];
  notice?: string;
}
export type Change =
  | { type: 'fix'; key: string; name: string }
  | { type: 'role'; name: string; voice: string; aliases: string[] };

/** 新角色沿用本书旁白的模型。已绑定的角色仍按各自的音色播放。 */
export function voices(gender: Gender, narrator?: string) {
  const legacy = ALL_VOICES.some((v) => v.id === narrator && v.resourceId === 'seed-tts-1.0');
  const resource = legacy ? 'seed-tts-1.0' : TTS2_RESOURCE;
  const prefix = 'zh_' + (gender === '男' ? 'male_' : 'female_');
  return ALL_VOICES.filter((v) => v.resourceId === resource && v.speaker.startsWith(prefix));
}

export function upgradeBook(book: Book) {
  const ordered = [...book.roles].sort((a, b) => Number(voiceLocked(b)) - Number(voiceLocked(a)));
  const migrated = voiceMigration(ordered.map((role) => role.voice));
  const used = new Set(migrated.values());
  for (const role of book.roles) {
    role.voice = migrated.get(role.voice)!;
    if (role.suggestion) {
      role.suggestion.voice = upgradeVoice(role.suggestion.voice, used);
      if (role.suggestion.voice === role.voice) delete role.suggestion;
    }
  }
  if ((book.schemaVersion ?? 1) > 2) throw Error('请升级扩展以读取新版小说档案');
  book.schemaVersion = 2;
  book.relations ??= [];
  book.roles.forEach((r, i) => {
    r.roleId ??= 'r' + i;
    r.source ??= '已有';
  });
  for (const role of book.roles.slice(3)) checkVoice(book, role);
  return book;
}

export function newBook(name: string, keys: string[], narrator: string): Book {
  const roles = [{ name: '旁白', aliases: [], voice: narrator }];
  for (const gender of ['男', '女'] as const) {
    roles.push({
      name: '配角' + gender + '声',
      aliases: [],
      voice: voices(gender, narrator).find((v) => v.id !== narrator)!.id,
    });
  }
  return upgradeBook({
    id: crypto.getRandomValues(new Uint32Array(4)).join('-'),
    name,
    keys,
    enabled: true,
    roles,
    fixes: {},
    version: 0,
  });
}

/** 标点保留在原片段中，模型只返回编号，不参与重写、偏移计算或音色选择。 */
export function split(text: string, index: number): Piece[] {
  const chunks = text.split(
    /(?=[“「『‘])|(?<=[”」』’])|(?="[^"]+"(?:[^"]*"[^"]*")*[^"]*$)|(?<=")(?=(?:[^"]*"[^"]*")*[^"]*$)/u,
  );
  const result: Piece[] = [];
  let prefix = '';
  for (const chunk of chunks) {
    if (!/[\p{L}\p{N}]/u.test(chunk)) {
      if (result.length) result.at(-1)!.text += chunk;
      else prefix += chunk;
    } else {
      result.push({ id: index + '.' + result.length, text: prefix + chunk });
      prefix = '';
    }
  }
  return result.length ? result : [{ id: index + '.0', text }];
}

/** 明确分隔符和时空跳转截断轮次，普通换段保留对话。 */
export function startsScene(text: string) {
  return /^\s*(?:第[零一二三四五六七八九十百千万\d]+[章节回卷幕]|[-—*＊=]{3,}|另一边[，。]|与此同时[，。]|次日|翌日|第二天|多年后|镜头转到|场景切换|另一边厢)/u.test(
    text,
  );
}

export function batch(texts: string[], novel: Novel, start: number, first: boolean, history: Turn[] = [], limit = 6) {
  const target: Piece[][] = [];
  let end = start,
    size = 0,
    count = 0;
  // 长句仍保持完整。限制片段数，避免一批短对白产生过多标注。
  const maxLines = first ? 2 : Math.max(2, Math.min(10, limit));
  const maxPieces = first ? 4 : 2 * maxLines;
  while (end < texts.length && target.length < maxLines) {
    const t = texts[end]!;
    const line = split(t, end);
    if (
      end > start &&
      (startsScene(t) ||
        count + line.length > maxPieces ||
        size + t.length > (first ? 320 : 600) ||
        (size > 280 && novel.paragraphs[end] !== novel.paragraphs[end - 1]))
    )
      break;
    target.push(line);
    count += line.length;
    size += t.length;
    end++;
  }
  const body = texts.slice(start, end).join('\n');
  const dialogue = (body.match(/[“「『"]/g) ?? []).length;
  const complex =
    dialogue > 1 ||
    /插话|打断|[他她]问|[他她]说/.test(body) ||
    (dialogue > 0 && !/[\p{Script=Han}]{2,6}(?:说|问|道|喊)/u.test(body));
  const past = complex ? 600 : 300,
    future = complex ? 900 : 300;
  let before = '',
    after = '';
  for (let i = start - 1; i >= 0 && before.length < past && !startsScene(texts[i + 1]!); i--)
    before = texts[i] + '\n' + before;
  for (let i = end; i < texts.length && after.length < future && !startsScene(texts[i]!); i++) {
    after += texts[i] + '\n';
    if (after.length >= 300 && /[\p{Script=Han}]{2,6}(?:说|问|道|喊)/u.test(texts[i]!)) break;
  }
  before = before.slice(-past).replace(/^[\uDC00-\uDFFF]/, '');
  after = after.slice(0, future).replace(/[\uD800-\uDBFF]$/, '');
  const turns = startsScene(texts[start]!) ? [] : history.slice(-4);
  const sample = before + body + after;
  const ranks = new Map<Role, number>();
  const roles = novel.book.roles.slice(3);
  for (const r of roles) {
    const names = [r.name, ...r.aliases];
    const recent = turns.findLastIndex((t) => names.includes(t.name) || names.includes(t.listener));
    const score = names.some((n) => body.includes(n))
      ? 100
      : recent >= 0
        ? 80 + recent
        : names.some((n) => before.includes(n) || after.includes(n))
          ? 40
          : 0;
    if (score) ranks.set(r, score);
  }
  const byId = new Map(roles.map((r) => [r.roleId, r]));
  const links = [];
  for (const rel of novel.book.relations ?? []) {
    const from = byId.get(rel.from),
      to = byId.get(rel.to);
    if (from && to && ranks.has(from) && (ranks.has(to) || sample.includes(rel.title))) {
      ranks.set(to, Math.max(60, ranks.get(to) ?? 0));
      links.push({ from, to, title: rel.title });
    }
  }
  const selected = [...ranks.keys()].sort((a, b) => ranks.get(b)! - ranks.get(a)!).slice(0, 16);
  const input: Batch = {
    before,
    after,
    turns,
    pieces: target.flat(),
    paragraphs: target.flatMap((line, k) => line.map(() => novel.paragraphs[start + k] ?? 0)),
    people: selected.map((role) => {
      const info = genderInfo(novel.book, role);
      return {
        name: role.name,
        aliases: [...role.aliases],
        ...(info.trusted && { gender: info.gender }),
        ...(role.age && { age: role.age }),
        ...(role.profile && { profile: role.profile }),
      };
    }),
    links: links
      .map((l) => ({ from: selected.indexOf(l.from) + 1, to: selected.indexOf(l.to) + 1, title: l.title }))
      .filter((l) => l.from && l.to)
      .slice(0, 16),
  };
  return { end, target, input };
}

export function validate(raw: unknown, pieces: Piece[]): Label[] {
  const labels = (raw as { labels?: Label[] })?.labels;
  if (
    !raw ||
    Object.keys(raw).some((k) => k !== 'labels' && k !== 'facts') ||
    !Array.isArray(labels) ||
    labels.length !== pieces.length
  )
    throw Error('分析结果不完整');
  for (const [i, l] of labels.entries()) {
    if (
      !l ||
      Object.keys(l).some(
        (k) =>
          !['id', 'name', 'kind', 'gender', 'tone', 'main', 'speaker', 'listener', 'basis', 'evidence'].includes(k),
      ) ||
      (l.basis !== undefined && !['明示', '未知', '轮次'].includes(l.basis)) ||
      (l.speaker !== undefined && (!Number.isInteger(l.speaker) || l.speaker < 0 || l.speaker > 16)) ||
      [l.listener, l.basis, l.evidence].some((x) => x !== undefined && (typeof x !== 'string' || x.length > 32)) ||
      l.id !== pieces[i]!.id ||
      !['旁白', '对白'].includes(l.kind) ||
      !['男', '女', '未知'].includes(l.gender) ||
      typeof l.main !== 'boolean' ||
      typeof l.name !== 'string' ||
      l.name.length > 32 ||
      !tones.includes(l.tone)
    )
      throw Error('分析标记无效');
  }
  return labels;
}

export function findRole(book: Book, name: string) {
  return book.roles.find((r) => r.name === name || r.aliases.includes(name));
}

export function changeBook(book: Book, edit: Change) {
  if (edit.type === 'fix') {
    if (!edit.name) delete book.fixes[edit.key];
    else if (findRole(book, edit.name)) book.fixes[edit.key] = edit.name;
    else throw Error('请先创建角色');
    return;
  }
  const name = edit.name.trim();
  const old = book.roles.find((r) => r.name === name);
  if (!name || name.length > 32 || (!edit.voice && old?.voice !== '')) throw Error('请填写角色名和音色');
  const aliases = [...new Set(edit.aliases.filter(Boolean))];
  if (aliases.length > 12 || aliases.some((a) => a.length > 32 || a === name)) throw Error('请检查别名，最多 12 个');
  if (book.roles.some((r) => r !== old && [name, ...aliases].some((n) => n === r.name || r.aliases.includes(n))))
    throw Error('姓名或别名已被其他角色使用');
  if (old) {
    old.blockedAliases = [...new Set([...(old.blockedAliases ?? []), ...old.aliases])].filter(
      (a) => !aliases.includes(a),
    );
    if (old.voice !== edit.voice) {
      delete old.suggestion;
      old.source = '手动';
    }
    Object.assign(old, { aliases, voice: edit.voice });
  } else book.roles.push({ name, aliases, voice: edit.voice, source: '手动', roleId: 'r' + book.roles.length });
}

// 音色名称仅用作初始排序依据。儿童与解说专用音色放到通用人声之后。
const preferences: Record<Profile, RegExp> = {
  年长: /儒雅|知性|温暖|渊博/,
  年轻: /少年|邻家|小天|学妹|青年/,
  活泼: /少年|爽快|学妹|小天|阳光/,
  沉稳: /儒雅|知性|渊博|刘飞/,
  温柔: /温柔|甜美|儒雅/,
};
export function fits(name: string, profile: Profile) {
  return preferences[profile].test(name);
}
export function chooseVoice(
  book: Book,
  gender: Gender,
  profile?: Profile,
  strict = false,
  unavailable?: ReadonlySet<string>,
) {
  if (gender === '未知') return;
  const pool = voices(gender, book.roles[0]!.voice).filter(
    (v) => !unavailable?.has(v.id) && !book.roles.some((r) => r.voice === v.id),
  );
  const match = profile && pool.find((v) => preferences[profile].test(v.name));
  if (strict) return match || undefined;
  return match || pool.find((v) => !/儿童|少儿|解说|播客/.test(v.name)) || pool[0];
}

/** 已播过的配音保持稳定。证据能推翻自动分配时先建议试听，不自动改写历史绑定。 */
export function checkVoice(book: Book, role: Role) {
  const { gender, trusted } = genderInfo(book, role);
  const current = voiceGender(role.voice);
  if (trusted && !voiceLocked(role) && current !== '未知' && current !== gender) {
    const candidate = chooseVoice(book, gender, role.profile)?.id ?? book.roles[gender === '男' ? 1 : 2]!.voice;
    if (voiceGender(candidate) === gender) {
      role.suggestion = { voice: candidate, reason: '性别' };
      return;
    }
  }
  if (role.suggestion?.reason === '性别') delete role.suggestion;
}

export function delivery(tone: Tone, narration: boolean) {
  if (tone === '自然') return;
  if (narration) return '以平稳清晰的旁白轻微表现' + tone + '，不要模仿人物对白';
  return tone;
}

export function partKey(texts: string[], page: string, index: number, i: number) {
  const mark = readingMark(texts, index);
  return [page, index, mark.sentence, mark.before, mark.after, i].join('/');
}

/** 先核对人物和性别，再分配声音。身份明确但尚未独立配音的人物可暂用配角或旁白。 */
export function resolveParts(
  texts: string[],
  novel: Novel,
  index: number,
  pieces: Piece[],
  labels: Label[],
  notice?: string,
  profiles?: Map<string, Profile>,
  unavailable?: ReadonlySet<string>,
  genders?: Map<string, Gender>,
): Part[] {
  const { book, page } = novel;
  return pieces.map((p, i) => {
    const key = partKey(texts, page, index, i);
    const l = labels[i];
    const continuing = l?.basis === '续句';
    let hint = continuing ? undefined : notice;
    const fixed = findRole(book, book.fixes[key] ?? '');
    const name = fixed?.name ?? (l?.kind === '对白' ? l.name.trim() : '');
    let role = fixed ?? findRole(book, name);
    const info = genderInfo(book, role);
    const staged = genders?.get(role?.name ?? name);
    const conflict = info.source === '证据冲突' || (info.source !== '手动' &&
      (staged === '未知' || (info.trusted && staged !== undefined && staged !== info.gender)));
    // 仅改这段时，原分析的性别可能属于完全不同的角色。
    const guess = fixed ? info.gender : l?.gender ?? '未知';
    const gender = conflict ? '未知' : info.trusted ? info.gender : staged ?? guess;
    const reliable = info.trusted || (!!staged && staged !== '未知');
    const identity = name && !/^(未知|不明|他|她|我|你|有人|男人|女人|男|女|旁白|说话人\d*)$/.test(name);
    const principal = !!identity && (!!l?.main || !!role || reliable);
    let reason = role?.voice ? (voiceLocked(role) ? '锁定音色' : '档案配音') : undefined;
    let character: string | undefined;
    if (!role?.voice && (fixed || l?.kind === '对白')) {
      const weak = !reliable && (l?.basis === '轮次' || l?.basis === '未知');
      if (principal && !weak && gender !== '未知') {
        const age = role?.age;
        const profile = role?.profile ?? profiles?.get(name) ??
          (age === '老年' ? '年长' : age && age !== '中年' ? '年轻' : undefined);
        const free = chooseVoice(book, gender, profile, false, unavailable);
        if (!role) {
          role = { name, aliases: [], voice: '', source: '自动', roleId: 'r' + book.roles.length };
          book.roles.push(role);
        }
        if (free) {
          role.voice = free.id;
          role.source = '自动';
          role.inferredGender = gender;
          reason = info.trusted ? info.source : reliable ? '原文证据' : 'AI 推测';
        } else hint = '独立音色不足，暂用配角声';
      }
      if (!role?.voice) {
        if (role || (principal && !weak) || (identity && l?.basis === '明示')) character = role?.name ?? name;
        if (gender === '未知') {
          hint = conflict ? '性别证据冲突，暂用旁白' : character ? '性别未确认，暂用旁白' : '说话人不明，暂用旁白';
          role = book.roles[0];
        } else {
          role = book.roles[gender === '男' ? 1 : 2];
          reason = '共用' + role!.name;
        }
      }
    }
    role ??= book.roles[0]!;
    return {
      ...p,
      key,
      role: role.name,
      character,
      gender,
      reason: fixed ? '手动指定' : continuing ? '同一段引语' : reason,
      voice: role.voice,
      tone: l?.tone ?? '自然',
      instruction: delivery(l?.tone ?? '自然', role === book.roles[0]),
      notice: fixed ? '手动指定' : hint,
    };
  });
}
