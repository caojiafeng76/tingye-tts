import { afterEach, expect, it, vi } from 'vitest';
import {
  batch,
  split,
  newBook,
  resolveParts,
  validate,
  changeBook,
  voices,
  type Novel,
  type Label,
} from '../lib/novel/core.ts';
import { analyze, services } from '../lib/novel/api.ts';
import { identity } from '../lib/novel/identity.ts';
import { DEFAULT_VOICE_ID } from '../lib/voices.ts';

const novel = (): Novel => ({
  book: newBook('夜航', ['book'], DEFAULT_VOICE_ID),
  page: 'page',
  run: 'demo',
  paragraphs: [],
});
const label: Label = { id: '0.0', kind: '对白', gender: '男', main: true, name: '陈风', tone: '急切' };
it.each(['openai', 'deepseek'] as const)('%s 省略姓名超过 300 字后仍能沿用最近的林雪', async (provider) => {
  const n = novel();
  changeBook(n.book, { type: 'role', name: '林雪', aliases: [], voice: 'lin' });
  const texts = ['林雪说。', '水'.repeat(260), '风'.repeat(260), '雨'.repeat(260), '“往左摸。”'];
  const { input } = batch(texts, n, 4, false, [{ name: '林雪', tone: '轻声', listener: '陈风' }]);
  const content = JSON.stringify({ labels: [{ ...label, id: '4.0', gender: '女', name: '林雪' }] });
  const data =
    provider === 'openai'
      ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] }
      : { choices: [{ finish_reason: 'stop', message: { content } }] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(data)));
  const result = await analyze(
    { provider, key: 'local', model: 'mock', allowed: true },
    input,
    new AbortController().signal,
  );
  expect(resolveParts(texts, n, 4, input.pieces, result)[0]?.voice).toBe('lin');
});
afterEach(() => vi.unstubAllGlobals());

it('保留中英文引号、空格、表情与嵌套标点', () => {
  for (const s of [
    '“快走，”她说，“别等了！”',
    '「哎！」 他回头。',
    '"Hi," she said, "hello."',
    '“风雨🌊『今晚』很大！”',
    '小船过桥。',
    '“他没有说完……',
  ]) {
    expect(
      split(s, 4)
        .map((p) => p.text)
        .join(''),
    ).toBe(s);
  }
  expect(split('“快走，”她说，“别等了！”', 2).map((p) => p.text)).toEqual(['“快走，”', '她说，', '“别等了！”']);
});
it('别名复用，两个男主角音色各自固定，换语气保留声音', () => {
  const n = novel();
  const role = (l: Partial<Label>) => resolveParts(['“当心！”'], n, 0, split('“当心！”', 0), [{ ...label, ...l }])[0]!;
  const chen = role({});
  const li = role({ name: '李林' });
  expect(new Set(n.book.roles.map((r) => r.voice)).size).toBe(5);
  expect(role({ tone: '轻声' }).voice).toBe(chen.voice);
  changeBook(n.book, { type: 'role', name: '李林', aliases: ['小林'], voice: li.voice });
  expect(role({ name: '小林', gender: '未知' }).voice).toBe(li.voice);
  expect(() => changeBook(n.book, { type: 'role', name: '陈风', aliases: ['小林'], voice: chen.voice })).toThrow();
  changeBook(n.book, { type: 'role', name: '李林', aliases: [], voice: li.voice });
  expect(role({ name: '小林', gender: '未知' }).role).toBe('旁白');
  expect(role({ name: '他' }).role).toBe('配角男声');
  expect(role({ name: '', gender: '女' }).role).toBe('配角女声');
  expect(role({ name: '', gender: '未知' }).role).toBe('旁白');
  expect(n.book.roles).toHaveLength(5);
  expect(novel().book.roles).toHaveLength(3);
});
it('无多余音色时不抢占已分配角色', () => {
  const n = novel();
  const parts = voices('男').map(
    (_, i) => resolveParts(['台词'], n, 0, split('台词', 0), [{ ...label, name: '人物' + i }])[0]!,
  );
  expect(parts.at(-1)?.role).toBe('配角男声');
  expect(parts.at(-1)?.notice).toContain('不足');
  expect(parts.at(-1)?.character).toBe('人物' + (parts.length - 1));
  expect(n.book.roles.at(-1)?.voice).toBe('');
});
it('人工纠正只绑定目标片段，跨页或原文已改时不套用，可撤销', () => {
  const n = novel();
  const read = (s = '“快走，”她说，“别等了！”') => resolveParts([s], n, 0, split(s, 0), []);
  const key = read()[2]!.key;
  changeBook(n.book, { type: 'fix', name: '配角女声', key });
  expect(read().map((p) => p.role)).toEqual(['旁白', '旁白', '配角女声']);
  expect(read('“快走，”她说，“下雨了！”')[2]?.role).toBe('旁白');
  n.page = 'other';
  expect(read()[2]?.role).toBe('旁白');
  n.page = 'page';
  changeBook(n.book, { type: 'fix', name: '', key });
  expect(read()[2]?.role).toBe('旁白');
  expect(JSON.stringify(n.book)).not.toContain('快走');
});
it('从实际播放点开始，限制目标和上下文，选区不取外部文字', () => {
  const texts = Array.from({ length: 40 }, (_, i) => String(i) + '雨'.repeat(220));
  const { input, end } = batch(texts, novel(), 16, true);
  expect(input.pieces[0]?.id).toBe('16.0');
  expect(end).toBe(17);
  expect(input.before.length).toBeLessThanOrEqual(300);
  expect(input.after.length).toBeLessThanOrEqual(300);
  expect(batch(['一', '二', '三', '四'], novel(), 0, true).end).toBe(2);
  expect(batch(['选中'], novel(), 0, true).input).toMatchObject({ before: '', after: '' });
});
it('只按可靠书籍路径识别，同域名和相似路径不合并', async () => {
  const key = (path: string) => identity('https://site.test' + path);
  expect((await key('/book/42/1'))[1]).toBe((await key('/book/42/2'))[1]);
  expect((await key('/book/42/1'))[1]).not.toBe((await key('/book/43/1'))[1]);
  expect(await key('/news/123')).toHaveLength(1);
  expect(await key('/story/1')).not.toEqual(await key('/story/2'));
});
it('不接受标注遗漏、错位、重复、越界语气或模型改写正文', () => {
  for (const labels of [
    [],
    [label, label],
    [{ ...label, id: '1.0' }],
    [{ ...label, tone: '任意' }],
    [{ ...label, text: '模型生成的文字' }],
  ])
    expect(() => validate({ labels }, split('原文', 0))).toThrow();
});
it.each(['openai', 'deepseek'] as const)('%s 仅发送分析密钥，拒绝臆造姓名和空响应', async (provider) => {
  const input = batch(['“来吧！”'], novel(), 0, true).input;
  const a = { provider, key: 'only-' + provider, allowed: true, model: services[provider].model };
  const output = JSON.stringify({ labels: [label] });
  const reply =
    provider === 'openai'
      ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }] }
      : { choices: [{ finish_reason: 'stop', message: { content: output } }] };
  const fake = vi
    .fn()
    .mockResolvedValueOnce(Response.json(reply))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response('', { status: 429 }));
  vi.stubGlobal('fetch', fake);
  const signal = new AbortController().signal;
  expect((await analyze(a, input, signal))[0]?.name).toBe('');
  expect(fake.mock.calls[0]?.[0]).toBe(services[provider].url);
  const init = fake.mock.calls[0]?.[1];
  expect(init.headers.Authorization).toBe('Bearer ' + a.key);
  expect(init.body).not.toContain(a.key);
  await expect(analyze(a, input, signal)).rejects.toThrow();
  await expect(analyze(a, input, signal)).rejects.toThrow('限流');
  await expect(analyze({ ...a, allowed: false }, input, signal)).rejects.toThrow();
  expect(fake).toHaveBeenCalledTimes(3);
});

it('拒绝虚构编号、错误证据和被喊到的听者，允许引用后置说话提示', async () => {
  const n = novel();
  changeBook(n.book, { type: 'role', name: '林雪', aliases: [], voice: 'lin' });
  const { input } = batch(['“林雪，快回来！”陈风喊道。'], n, 0, true);
  const run = async (patch: Partial<Label>) => {
    const content = JSON.stringify({
      facts: [],
      labels: [
        { ...label, speaker: 0, basis: '明示', evidence: '0.1', ...patch },
        { ...label, id: '0.1', kind: '旁白' },
      ],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })),
    );
    return (
      await analyze(
        { provider: 'deepseek', key: 'local', model: 'mock', allowed: true },
        input,
        new AbortController().signal,
      )
    )[0];
  };
  expect(await run({})).toMatchObject({ name: '陈风', main: true });
  for (const p of [{ speaker: 2 }, { speaker: 1, name: '林雪' }, { evidence: '9.9' }, { listener: '陈风' }])
    expect((await run(p))?.name).toBe('');
});

it.each(['openai', 'deepseek'] as const)('%s 短格式保留对白证据和语气，拒绝缺失或多余字段', async (provider) => {
  const input = batch(['“慢点。”林雪说。'], novel(), 0, true).input;
  const first = { id: '0.0', tone: '轻声', s: 0, n: '林雪', l: '', b: '明示', e: '0.1', g: '女', m: true };
  const run = async (label: unknown) => {
    const content = JSON.stringify({ labels: [label, { id: '0.1', tone: '自然' }], facts: [] });
    const data =
      provider === 'openai'
        ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] }
        : { choices: [{ finish_reason: 'stop', message: { content } }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(data)));
    return analyze({ provider, key: 'local', model: 'mock', allowed: true }, input, new AbortController().signal);
  };
  expect(await run(first)).toMatchObject([
    { kind: '对白', tone: '轻声', name: '林雪', main: true, evidence: '0.1' },
    { kind: '旁白', name: '', tone: '自然' },
  ]);
  await expect(run({ ...first, e: undefined })).rejects.toThrow();
  await expect(run({ ...first, voice: '虚构' })).rejects.toThrow();
});
