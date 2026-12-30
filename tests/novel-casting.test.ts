import { afterEach, expect, it, vi } from 'vitest';
import { analyzeBatch } from '../lib/novel/api.ts';
import { batch, changeBook, findRole, newBook, split, upgradeBook, type Gender, type Label, type Novel } from '../lib/novel/core.ts';
import { applyEdit, roleEdit } from '../lib/novel/edits.ts';
import { genderInfo, voiceGender, voiceLocked } from '../lib/novel/evidence.ts';
import { descriptors, remember, verifyFacts } from '../lib/novel/facts.ts';
import { Scene } from '../lib/novel/scene.ts';
import { ALL_VOICES } from '../lib/voices.ts';

const voice = (name: string) => ALL_VOICES.find((v) => v.name === name + ' 2.0')!.id;
const novel = (paragraphs = [0, 0, 0, 0, 0]): Novel => ({
  book: newBook('试读', ['a'], voice('邻家女孩')), page: 'chapter', run: 'r', paragraphs,
});
const speak = (name: string, gender: Gender, patch: Partial<Label> = {}): Label => ({
  id: '0.0', kind: '对白', name, gender, main: true, tone: '自然', basis: '明示', ...patch,
});
const narrator = speak('', '未知', { kind: '旁白', main: false });
function family(n: Novel, title: string, subject = '林景') {
  const piece = split('陆宁是' + subject + '的' + title + '。', 0);
  const [fact] = verifyFacts([{ type: '关系', subject, value: '陆宁', title, evidence: '0.0' }], piece);
  expect(remember(n.book, fact!, 'p')).toBe(true);
  return findRole(n.book, '陆宁')!;
}
afterEach(() => vi.unstubAllGlobals());

for (const [title, expected] of [['哥哥', '男'], ['妹妹', '女']] as const) {
  it.each(['男', '女', '未知'] as const)(title + '跨章节保留身份，覆盖本轮的 %s 标记', (gender) => {
    const n = novel();
    family(n, title);
    const scene = new Scene(n, ['林景看向陆宁，陆宁说道：“走吧。”']);
    const input = scene.input(0, true).input;
    expect(input.people).toEqual([
      { name: '林景', aliases: [] }, { name: '陆宁', aliases: [], gender: expected },
    ]);
    expect(input.links).toEqual([{ from: 1, title, to: 2 }]);
    expect(JSON.stringify(input)).not.toContain('bigtts');
    const p = scene.line(0, [narrator, speak('陆宁', gender, { main: false, basis: '轮次' })])[1]!;
    expect(voiceGender(p.voice)).toBe(expected);
    expect(findRole(n.book, '陆宁')!.voice).toBe('');
    expect(scene.start(p)).toBe(true);
    expect(findRole(n.book, '陆宁')!.voice).toBe(p.voice);
  });
}

it('人物性别证据冲突时明确提示，手动性别优先，恢复自动判断后保留原证据', () => {
  const n = novel();
  const role = family(n, '哥哥');
  family(n, '女儿', '老王');
  expect(genderInfo(n.book, role).source).toBe('证据冲突');
  const read = () => new Scene(n, ['“来了。”']).line(0, [speak('陆宁', '女')])[0]!;
  expect(read()).toMatchObject({ role: '旁白', character: '陆宁', notice: expect.stringContaining('冲突') });
  const edit = (gender: Gender) => roleEdit(role, '', '', [], { gender, locked: false });
  const stale = edit('女');
  applyEdit(n.book, edit('男'));
  expect(voiceGender(read().voice)).toBe('男');
  expect(() => applyEdit(n.book, stale)).toThrow('已变化');
  applyEdit(n.book, edit('未知'));
  expect(genderInfo(n.book, role).source).toBe('证据冲突');
});

it('无性别的旧角色不凭一轮猜测绑定，临时旁白明确给出原因', () => {
  const n = novel();
  family(n, '同学');
  const scene = new Scene(n, ['“是我。”', '“就这样。”']);
  const first = scene.line(0, [speak('陆宁', '未知')])[0]!;
  expect(first.notice).toContain('性别未确认');
  const second = scene.line(1, [speak('陆宁', '女', { main: false, basis: '轮次' })])[0]!;
  expect(second.role).toBe('配角女声');
  scene.start(second);
  expect(findRole(n.book, '陆宁')!.voice).toBe('');
});

it('按轮次推断的性别不能因为对白跨句就变成永久绑定', () => {
  const n = novel();
  const role = family(n, '同学');
  const scene = new Scene(n, ['“我在这里。', '能看到吗？”']);
  const first = scene.line(0, [speak('陆宁', '男', { main: false, basis: '轮次' })])[0]!;
  const next = scene.line(1, [speak('林景', '女')])[0]!;
  expect(first.role).toBe('配角男声');
  expect(next.voice).toBe(first.voice);
  scene.start(next);
  expect(role.voice).toBe('');
});

it('手动纠正为尚未配音的人物时，不沿用错误说话人的性别', () => {
  const n = novel();
  const role = family(n, '同学');
  const texts = ['“是我。”'];
  const labels = [speak('林景', '女')];
  const { key } = new Scene(n, texts).line(0, labels)[0]!;
  changeBook(n.book, { type: 'fix', name: role.name, key });
  const fixed = new Scene(n, texts).line(0, labels)[0]!;
  expect(fixed).toMatchObject({ character: '陆宁', role: '旁白', gender: '未知' });
});

it('年龄与性别需字面证据，只在听完后保存，后续向模型提供已核实的信息', () => {
  const n = novel();
  const text = '陆宁是位中年男子，陆宁低声说：“走吧。”';
  const scene = new Scene(n, [text]);
  const facts = descriptors(split(text, 0), ['陆宁']);
  expect(facts.map((f) => f.value)).toEqual(['男', '中年']);
  scene.stage(facts);
  const [first, second] = scene.line(0, [narrator, speak('陆宁', '女')]);
  expect(voiceGender(second!.voice)).toBe('男');
  expect(n.book.roles.length).toBe(3);
  scene.finish(first!);
  expect(findRole(n.book, '陆宁')).toMatchObject({ age: '中年', gender: '男' });
  expect(batch(['陆宁来了。'], n, 0, true).input.people[0]).toMatchObject({ gender: '男', age: '中年' });
  expect(descriptors(split('陆宁已经年过六旬。', 0), ['陆宁'])[0]?.value).toBe('老年');
  for (const raw of [
    '陆宁不是个男人。', '听说陆宁是位女子。', '陆宁像个女孩。', '陆宁是林景的朋友。', '“陆宁是男子。”',
    '陆宁是少年的父亲。', '陆宁是年轻人的朋友。', '陆宁十七岁的时候。',
  ])
    expect(descriptors(split(raw, 0), ['陆宁'])).toEqual([]);
  expect(verifyFacts([{ ...facts[0]!, value: '女' }], split(text, 0))).toEqual([]);
});

it('历史自动错配只给换声建议，修改别名不锁声，确认后不再改动', () => {
  const n = novel();
  const scene = new Scene(n, ['“来。”']);
  const first = scene.line(0, [speak('陆宁', '女')])[0]!;
  scene.start(first);
  const role = findRole(n.book, '陆宁')!;
  expect(genderInfo(n.book, role)).toMatchObject({ trusted: false, source: 'AI 推测' });
  expect(batch(['陆宁到了。'], n, 0, true).input.people[0]?.gender).toBeUndefined();
  applyEdit(n.book, roleEdit(role, '', role.voice, ['小宁']));
  expect(voiceLocked(role)).toBe(false);
  family(n, '哥哥');
  expect(role.voice).toBe(first.voice);
  expect(role.suggestion?.reason).toBe('性别');
  expect(voiceGender(role.suggestion!.voice)).toBe('男');
  const old = structuredClone(n.book);
  delete old.roles[3]!.suggestion;
  expect(upgradeBook(old).roles[3]!.suggestion?.reason).toBe('性别');
  applyEdit(n.book, roleEdit(role, '', role.suggestion!.voice, role.aliases));
  expect(role.suggestion).toBeUndefined();
  expect(voiceLocked(role)).toBe(true);
  expect(new Scene(n, ['“走。”']).line(0, [speak('小宁', '女')])[0]!.voice).toBe(role.voice);
});

it('用户选择的跨性别配音保持锁定，解除锁定后可核对建议，过期的锁定操作不覆盖新音色', () => {
  const n = novel();
  const role = family(n, '哥哥');
  applyEdit(n.book, roleEdit(role, '', voice('知性灿灿'), []));
  expect(role.suggestion).toBeUndefined();
  const unlock = () => roleEdit(role, '', role.voice, [], { gender: '未知', locked: false });
  const stale = unlock();
  applyEdit(n.book, roleEdit(role, '', voice('甜美小源'), []));
  expect(() => applyEdit(n.book, stale)).toThrow('已变化');
  applyEdit(n.book, unlock());
  expect(role.suggestion?.reason).toBe('性别');
  expect(role.voice).toBe(voice('甜美小源'));
});

it.each([['“', '”'], ['「', '」'], ['『', '』'], ['"', '"']])('同一段 %s 跨句、跨批、超时仍保持说话人，遇到闭引号恢复旁白', (start, end) => {
  const n = novel();
  const texts = [start + '天亮了。', '该走了。', '快点。', '你听。' + end + '风吹过。', '“你是谁？”'];
  const scene = new Scene(n, texts);
  const first = scene.line(0, [speak('陆宁', '男')])[0]!;
  expect(scene.input(1, false).input.continuation).toBe('陆宁');
  expect(scene.line(1, [narrator])[0]).toMatchObject({ role: '陆宁', voice: first.voice });
  expect(scene.line(2, [speak('林景', '女', { tone: '急切' })])[0]).toMatchObject({ voice: first.voice, tone: '急切' });
  const last = scene.line(3, [], '分析中，旁白接读');
  expect(last[0]).toMatchObject({ role: '陆宁', reason: '同一段引语' });
  expect(last[0]?.notice).toBeUndefined();
  expect(last[1]?.role).toBe('旁白');
  expect(scene.line(4, [speak('林景', '女')])[0]!.role).toBe('林景');
});

it('换段、跳读或切换场景后不沿用未闭合引号，单句纠正不影响后文', () => {
  const n = novel([0, 0, 0, 1]);
  const texts = ['“来。', '停下。', '走吧。', '回家吧。'];
  const scene = new Scene(n, texts);
  scene.line(0, [speak('陆宁', '男')]);
  const second = scene.line(1, [narrator])[0]!;
  expect(new Scene(n, texts).line(2, [narrator])[0]?.role).toBe('旁白');
  changeBook(n.book, { type: 'fix', key: second.key, name: '配角女声' });
  const fresh = new Scene(n, texts);
  fresh.reserve([second], scene);
  expect(fresh.line(1, [narrator])[0]?.role).toBe('配角女声');
  expect(fresh.line(2, [narrator])[0]?.role).toBe('陆宁');
  expect(fresh.line(3, [narrator])[0]?.role).toBe('旁白');
  const switched = new Scene(n, [texts[0]!, '第二天，街上很安静。']);
  switched.line(0, [speak('陆宁', '男')]);
  expect(switched.line(1, [narrator])[0]?.role).toBe('旁白');
});

it('错号按相邻明确说话提示核对，错误的听者、别名或证据不残留女声', async () => {
  const n = novel();
  const role = family(n, '哥哥');
  changeBook(n.book, { type: 'role', name: '林景', voice: voice('知性灿灿'), aliases: ['小景'] });
  async function inspect(text: string, evidence: string) {
    const { input } = batch([text], n, 0, true);
    const labels = input.pieces.map((piece) => piece.text.startsWith('“')
      ? { id: piece.id, tone: '自然', s: 1, n: '', l: '', b: '明示', e: evidence, g: '女', m: true }
      : { id: piece.id, tone: '自然' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ labels, facts: [] }) }] }],
    })));
    const result = await analyzeBatch({ provider: 'openai', key: 'offline', allowed: true, model: 'local' }, input, new AbortController().signal);
    return result.labels.find((l) => l.kind === '对白');
  }
  expect(await inspect('陆宁开口说：“快走。”林景点头。', '0.0')).toMatchObject({ name: role.name, gender: '男' });
  expect(await inspect('陆宁看着林景：“小景，快走。”', '0.0')).toMatchObject({ name: '', gender: '未知' });
  expect(await inspect('“快走。”林景点头。', '6.7')).toMatchObject({ name: '', gender: '未知' });
});
