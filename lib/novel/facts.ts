import { ALL_VOICES } from '../voices.ts';
import { fits, checkVoice, chooseVoice, findRole, type Book, type Fact, type Piece, type Profile, type Role } from './core.ts';
import { genderInfo, voiceGender, type Age } from './evidence.ts';

const traits: Record<Profile, RegExp> = {
  年长: /年过[六七八九]旬|年过[六七八九]十|年迈|苍老|老年人|[六七八九]十[一二三四五六七八九]?岁/,
  年轻: /年轻|少年|少女|青年|二十[一二三四五六七八九]?岁/,
  沉稳: /沉稳|稳重|低沉|浑厚/,
  温柔: /温柔|温婉|柔和/,
  活泼: /活泼|开朗|俏皮/,
};
const kin =
  /^(哥哥|弟弟|姐姐|妹妹|父亲|母亲|儿子|女儿|丈夫|妻子|师父|师傅|师兄|师姐|师弟|师妹|徒弟|朋友|同学|老师|学生)$/;
const nameOK = (s: string) =>
  /^[\p{L}\p{N}·]{1,32}$/u.test(s) &&
  !kin.test(s) &&
  !/^(他|她|它|我|你|他人|有人|男人|女人|女孩|男孩|未知|旁白|配角[男女]声|那人|说话人\d*)$/.test(s);

export const uncertain = /[?？]|未必|不是|并非|不叫|否认|谎称|假装|冒充|听说|据说|传闻|自称|好像|似乎|仿佛|可能|也许|难道|大概|不确定|如果|猜测|以为|怀疑|莫非|或许/;
const ages: [Age, RegExp][] = [
  ['儿童', /^(?:小男孩|小女孩|儿童|孩童|[一二三四五六七八九十]岁|[1-9]岁)/],
  ['少年', /^(?:少年|少女|十[一二三四五六七八九]岁|1\d岁)/],
  ['青年', /^(?:青年|年轻|二十[一二三四五六七八九来]?岁|2\d岁)/],
  ['中年', /^(?:中年|[三四五]十[一二三四五六七八九来]?岁|[3-5]\d岁)/],
  ['老年', /^(?:老年|年迈|年过[六七八九][十旬]|[六七八九]十[一二三四五六七八九来]?岁|[6-9]\d岁)/],
];

/** 人名必须处于完整陈述的主语位置。称谓的性别由关系的方向单独确定。 */
export function descriptors(pieces: Piece[], names: Iterable<string>): Fact[] {
  const result: Fact[] = [];
  const candidates = [...new Set(names)].filter(nameOK);
  for (const { text, id } of pieces) {
    if (uncertain.test(text) || /^[“「『"‘]/.test(text)) continue;
    for (const phrase of text.replace(/\s/g, '').split(/[，。、：；！,;:!]/u)) {
      for (const subject of candidates) {
        if (!phrase.startsWith(subject)) continue;
        const raw = phrase.slice(subject.length);
        const desc = raw.replace(/^(?:(?:是|就是)(?:一个|一位|一名|个|位|名)?|今年|已经|已)/, '');
        const add = (type: Fact['type'], value: string) =>
          result.push({ type, subject, value, title: '', evidence: id });
        if (/^(?:是|就是)/.test(raw)) {
          const person = desc.replace(/^(?:年轻|年迈|中年|老年|青年|年幼|年长|小)(?:的)?/, '');
          if (/^(?:男子|男人|男性|男生|男孩|男士)$/.test(person)) add('性别', '男');
          if (/^(?:女子|女人|女性|女生|女孩|女士|少女)$/.test(person)) add('性别', '女');
        }
        if (desc === raw && !/^年过/.test(desc)) continue;
        // “陆宁是少年的父亲”描述的是亲属关系，不能把少年的年龄记到陆宁身上。
        const age = ages.find(([, pattern]) => {
          const start = pattern.exec(desc);
          return start && /^(?:的?(?:男子|女子|男人|女人|男性|女性|男孩|女孩|人))?$/.test(desc.slice(start[0].length));
        });
        if (age) add('年龄', age[0]);
      }
    }
  }
  return result;
}

/** 仅接受有明确字面依据的单片段事实。疑问、否定与推测宁可漏掉。 */
export function verifyFacts(raw: unknown, pieces: Piece[]): Fact[] {
  if (!Array.isArray(raw)) return [];
  const facts: Fact[] = [];
  for (const f of raw.slice(0, 8)) {
    if (!f || typeof f !== 'object') continue;
    const { type, subject, value, title, evidence } = f;
    if (
      [subject, value, title, evidence].some((x) => typeof x !== 'string' || x.length > 32) ||
      !nameOK(subject) ||
      subject === value
    )
      continue;
    const text = pieces.find((p) => p.id === evidence)?.text;
    if (!text || uncertain.test(text)) continue;
    const source = text.replace(/[\s“”「」『』"‘’]/g, '');
    const exact = (pattern: string) =>
      new RegExp('(?:^|[，。、：；！,;:!])' + pattern + '(?=$|[，。、：；！,;:!])', 'u').test(source);
    if (type === '性别' || type === '年龄') {
      const match = descriptors([{ text, id: evidence }], [subject]).find((f) => f.type === type && f.value === value);
      if (match) facts.push(match);
    } else if (
      type === '别名' &&
      nameOK(value) &&
      exact(subject + '(?:的)?(?:小名|乳名|别名|昵称|绰号|外号|又名|原名|也叫|又叫)(?:是|叫|为)?' + value)
    ) {
      facts.push({ type, subject, value, title: '', evidence });
    } else if (
      type === '关系' &&
      nameOK(value) &&
      kin.test(title) &&
      (exact(value + '(?:是|就是)' + subject + '的' + title) ||
        exact(subject + '的' + title + '(?:是|叫|名叫)' + value))
    ) {
      facts.push({ type, subject, value, title, evidence });
    } else if (type === '特征' && Object.hasOwn(traits, value)) {
      const desc = source.split(/[，。、：；！,;:!]/).find((s) => s.startsWith(subject));
      if (
        desc &&
        new RegExp(
          '^(?:已经|今年|已|性格|声音|的声音|生性|是个|是位|是一个)*(?:' + traits[value as Profile].source + ')',
        ).test(desc.slice(subject.length))
      )
        facts.push({ type, subject, value, title: '', evidence });
    }
  }
  return facts;
}

function person(book: Book, name: string): Role {
  let r = findRole(book, name);
  if (!r) {
    r = { roleId: 'r' + book.roles.length, name, aliases: [], voice: '', source: '自动' };
    book.roles.push(r);
  }
  return r;
}

/** 关系的方向是 subject 的 title 为 value，不将称呼写入别名。 */
export function remember(book: Book, f: Fact, mark: string): boolean {
  const { subject, value, type, title } = f;
  const known = findRole(book, subject);
  if (type === '别名') {
    if (findRole(book, value) || known?.blockedAliases?.includes(value) || (known?.aliases.length ?? 0) >= 12)
      return false;
    person(book, subject).aliases.push(value);
    return true;
  }
  if (type === '关系') {
    const other = findRole(book, value);
    if (known && known === other) return false;
    const links = (book.relations ??= []);
    if (known && links.some((l) => l.from === known.roleId && l.title === title)) return false;
    const from = person(book, subject),
      to = person(book, value);
    links.push({ from: from.roleId!, to: to.roleId!, title, mark });
    checkVoice(book, to);
    return true;
  }
  const role = person(book, subject);
  if (type === '性别') {
    if (role.gender === value || role.gender === '未知' || (value !== '男' && value !== '女')) return false;
    role.gender = role.gender ? '未知' : value;
    checkVoice(book, role);
    return true;
  }
  if (type === '年龄') {
    if (role.age === value) return false;
    role.age = value as Age;
    return true;
  }
  if (role.profile === value) return false;
  role.profile = value as Profile;
  checkVoice(book, role);
  if (role.suggestion?.reason === '性别') return true;
  delete role.suggestion;
  const current = ALL_VOICES.find((v) => v.id === role.voice);
  if (current) {
    const info = genderInfo(book, role);
    const gender = info.trusted ? info.gender : voiceGender(role.voice);
    if (gender !== voiceGender(role.voice)) return true;
    const candidate = chooseVoice(book, gender, role.profile, true);
    if (candidate && !fits(current.name, role.profile)) role.suggestion = { voice: candidate.id, reason: role.profile };
  }
  return true;
}
