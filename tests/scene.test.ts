import { expect, it } from 'vitest';
import {
  batch,
  changeBook,
  newBook,
  findRole,
  chooseVoice,
  delivery,
  resolveParts,
  split,
  type Fact,
  type Label,
  type Novel,
} from '../lib/novel/core.ts';
import { Scene } from '../lib/novel/scene.ts';
import { remember, verifyFacts } from '../lib/novel/facts.ts';
import { DEFAULT_VOICE_ID } from '../lib/voices.ts';
const novel = (): Novel => ({
  book: newBook('渡口', ['book'], DEFAULT_VOICE_ID),
  page: 'p',
  run: 'test',
  paragraphs: [0, 0, 1, 2],
});
const alias: Fact = { type: '别名', subject: '沈禾', value: '小禾', title: '', evidence: '0.0' };
const kin: Fact = { type: '关系', subject: '徐川', value: '徐阳', title: '哥哥', evidence: '0.0' };
const main: Label = { id: '0.0', kind: '对白', name: '林雪', gender: '女', tone: '轻声', main: true };

it('已核实的说话人进入最近轮次，换场后重置，未播的角色不进入正式档案', () => {
  const n = novel(),
    texts = ['“别开灯。”', '“往左摸。”', '第二天，另一个女孩来了。', '“谁呀？”'];
  const scene = new Scene(n, texts);
  const first = scene.line(0, [main])[0]!;
  expect(n.book.roles).toHaveLength(3);
  expect(scene.input(1, false).input.turns?.[0]?.name).toBe('林雪');
  expect(scene.input(1, false).input.after).not.toContain('女孩');
  expect(scene.start(first)).toBe(true);
  expect(scene.start(first)).toBe(false);
  expect(scene.input(2, false).input).toMatchObject({ before: '', turns: [], people: [] });
  expect(scene.input(3, false).input.turns).toEqual([]);
  expect(scene.line(3, [{ ...main, name: '', gender: '未知' }])[0]?.role).toBe('旁白');
});
it('复杂对白扩大上下文但保留目标和段落，普通叙事保持短窗口', () => {
  const n = novel(),
    texts = ['“有人吗？”', '水'.repeat(299), '风'.repeat(299), '林雪问道。', '水'.repeat(299)];
  const x = batch(texts, n, 0, true).input;
  expect(x.pieces.length).toBe(2);
  expect(x.after).toContain('林雪');
  const y = batch(['“谁？”', ...Array(8).fill('雨'.repeat(285))], n, 0, true).input;
  expect(y.after.length).toBe(900);
  expect(y.paragraphs).toEqual([0, 0]);
  expect(batch(['天亮了。', ...Array(8).fill('雨'.repeat(285))], n, 0, true).input.after.length).toBe(300);
});
it('明确别名只在证据播完后生效，重复、推测、否定、无效引用和冲突不会覆盖', () => {
  const n = novel(),
    texts = ['沈禾的小名叫小禾。'];
  const s = new Scene(n, texts);
  const facts = verifyFacts([alias, kin, { ...alias, evidence: '2.0' }, null], split(texts[0]!, 0));
  expect(facts).toEqual([alias]);
  s.stage(facts);
  const p = s.line(0, [])[0]!;
  s.start(p);
  expect(findRole(n.book, '小禾')).toBeUndefined();
  expect(s.finish(p)).toBe(true);
  expect(s.finish(p)).toBe(false);
  expect(findRole(n.book, '小禾')?.name).toBe('沈禾');
  expect(s.stage(facts)).toBe(false);
  for (const text of ['沈禾的小名叫小禾吗？', '传闻沈禾的小名叫小禾。', '沈禾的小名不是小禾。', '小禾看着沈禾。'])
    expect(verifyFacts([alias], split(text, 0))).toEqual([]);
  expect(remember(n.book, { ...alias, subject: '李禾' }, 'm')).toBe(false);
  changeBook(n.book, { type: 'role', name: '沈禾', aliases: [], voice: 'my' });
  expect(remember(n.book, alias, 'm')).toBe(false);
});
it('两对兄弟各有关系，哥哥不写成全书别名，迟到的证据只落档一次', () => {
  const n = novel(),
    s = new Scene(n, ['徐阳是徐川的哥哥。']);
  const p = s.line(0, [])[0]!;
  s.finish(p);
  expect(s.stage(verifyFacts([kin], split(p.text, 0)))).toBe(true);
  expect(remember(n.book, { ...kin, subject: '李林', value: '李明' }, 'b')).toBe(true);
  expect(findRole(n.book, '哥哥')).toBeUndefined();
  const input = batch(['徐川说：“哥哥！”'], n, 0, true).input;
  expect(input.people.map((p) => p.name)).toEqual(['徐川', '徐阳']);
  expect(input.links).toEqual([{ from: 1, to: 2, title: '哥哥' }]);
  expect(n.book.relations).toHaveLength(2);
  expect(JSON.stringify(n.book)).not.toContain('徐阳是徐川的哥哥');
});
it('明确新特征仅提出建议，首次选声避开专用音色，手动改声才生效', () => {
  const n = novel(),
    b = n.book;
  const voice = chooseVoice(b, '男', '年轻')!;
  expect(voice.name).toBe('小天 2.0');
  changeBook(b, { type: 'role', name: '顾远', aliases: [], voice: voice.id });
  const f = { type: '特征', subject: '顾远', value: '年长', title: '', evidence: '0.0' };
  const [fact] = verifyFacts([f], split('顾远已经年过六旬。', 0));
  expect(fact).toEqual(f);
  const role = findRole(b, '顾远')!;
  expect(remember(b, fact!, 'k')).toBe(true);
  expect(role.suggestion?.reason).toBe('年长');
  expect(role.voice).toBe(voice.id);
  const next = role.suggestion!.voice;
  changeBook(b, { type: 'role', name: '顾远', aliases: [], voice: next });
  expect(role.suggestion).toBeUndefined();
  expect(role.voice).toBe(next);
  expect(chooseVoice(b, '女')?.name).not.toMatch(/儿童|少儿/);
  expect(delivery('急切', true)).not.toBe(delivery('急切', false));
  expect(delivery('自然', true)).toBeUndefined();
  expect(resolveParts(['原文'], n, 0, split('原文', 0), [main])[0]?.instruction).toBe('轻声');
});
