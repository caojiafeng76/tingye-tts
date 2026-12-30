import { afterEach, expect, it, vi } from 'vitest';
import { analyzeBatch } from '../lib/novel/api.ts';
import { chapterHint, chapterIndex, chapterNumber } from '../lib/novel/chapter.ts';
import { changeBook, newBook, split, type Label, type Novel } from '../lib/novel/core.ts';
import { recap, recordPlot, verifyPlot, type PlotFact } from '../lib/novel/plot.ts';
import { Scene } from '../lib/novel/scene.ts';
import { pageKey } from '../lib/progress.ts';
import { XIAOHE_V2 } from '../lib/voices.ts';

const novel = (number = 1): Novel => ({
  book: newBook('雾港', ['book'], XIAOHE_V2), run: 'n', page: 'p' + number, chapter: { number }, paragraphs: [0, 0, 0, 0],
});
const narrator: Label = { id: '0.0', kind: '旁白', name: '', gender: '未知', main: false, tone: '自然' };
const note: PlotFact = { kind: '摘要', evidence: '0.0', text: '林雪赶到了雾港' };
const reveal: PlotFact = { kind: '身份揭示', evidence: '1.0', text: '夜莺的真名是林雪', pair: ['夜莺', '林雪'] };
const clue = { type: '身份揭示', evidence: '0.0', title: '的真名是', subject: '夜莺', value: '林雪' };
const first = { page: 'p1', number: 1, first: 0 };
const after = (n: Novel, number = 2, text = '夜莺与陆宁来到了码头。') =>
  new Scene({ ...novel(number), book: n.book }, [text]).input(0, true).input;
afterEach(() => vi.unstubAllGlobals());

it('中文章序、标题优先、同站上章指纹与合订本分章', async () => {
  expect(chapterNumber('雾港 第一千零二十四章 归来')).toBe(1024);
  expect(chapterNumber('第二〇三回')).toBe(203);
  expect(chapterNumber('第十二章')).toBe(12);
  expect(chapterNumber('第一百二十七章')).toBe(127);
  const hint = await chapterHint('https://read.test/book/18/99.html', '第32章', '/previous');
  expect(hint).toEqual({ number: 32, route: 99, previous: await pageKey('https://read.test/previous') });
  expect(await chapterHint('https://read.test/a', '', 'https://other.test/prev')).toEqual({});
  const parts = chapterIndex(['第一章', '飞雪。', '第二章', '雾港。'], 'p', hint);
  expect(parts.map((p) => [p.number, p.first])).toEqual([[1, 0], [1, 0], [2, 2], [2, 2]]);
});

it('只接受旁白原句中的短分句，拒绝假设、传闻、否认、对白与伪造证据', () => {
  const parse = (s: string, label = narrator) => verifyPlot([clue], split(s, 0), [label]);
  expect(parse('夜莺的真名是林雪。')).toEqual([{ ...reveal, evidence: '0.0' }]);
  for (const s of ['据说夜莺的真名是林雪。', '夜莺的真名是林雪吗？', '夜莺的真名是林雪？',
    '如果夜莺的真名是林雪，怎么办？', '夜莺的真名是小雪。', '“夜莺的真名是林雪。”', '梦中，夜莺的真名是林雪。'])
    expect(parse(s)).toEqual([]);
  expect(parse('夜莺的真名是林雪。', { ...narrator, kind: '对白' })).toEqual([]);
  const event = { type: '事件', value: '陆宁丢失了密信', subject: '陆宁', title: '', evidence: '0.0' };
  const pieces = split('陆宁丢失了密信。', 0);
  expect(verifyPlot([null, { ...event, evidence: '2.0' }, { ...event, value: '陆宁找回了密信' }, event, event], pieces, [narrator]))
    .toEqual([{ kind: '事件', text: event.value, actor: '陆宁', evidence: '0.0' }]);
  expect(verifyPlot([event], split('陆宁并未丢失了密信。', 0), [narrator])).toEqual([]);
});

it('预取、跳读和未结束的说话内容不入档，迟到的证据和重听只记一次', () => {
  const n = novel();
  const texts = [note.text + '。', reveal.text + '。', '继续。'];
  const scene = new Scene(n, texts);
  scene.stage([], [note, reveal]);
  const p = scene.line(0, [narrator])[0]!;
  scene.line(1, [narrator]);
  scene.start(p);
  expect(n.book.plot).toBeUndefined();
  expect(scene.input(2, false).input.story).toEqual([]);
  expect(scene.finish(p)).toBe(true);
  expect(scene.stage([], [note])).toBe(false);
  expect(n.book.plot?.chapters[0]?.notes).toHaveLength(1);
  const seek = new Scene(n, texts);
  expect(seek.input(0, true).input.story).toEqual([]);
  expect(seek.input(1, true).input.story).toEqual([{ kind: '摘要', text: note.text }]);
  expect(after(n).story).toEqual([{ kind: '摘要', text: note.text }]);
  const heard = seek.line(1, [narrator])[0]!;
  seek.finish(heard);
  expect(seek.stage([], [reveal])).toBe(true);
  expect(seek.stage([], [reveal])).toBe(false);
  expect(seek.input(1, true).input.story).toHaveLength(1);
  expect(seek.input(2, true).input.story).toHaveLength(2);
  const updated = new Scene(n, ['此处已改。', '此处也改了。', '继续。']);
  expect(updated.input(2, true).input.story).toEqual([]);
  const other = novel();
  const dialogue = new Scene(other, ['“我听说。', reveal.text + '。', '别告诉别人。”']);
  dialogue.line(0, [{ ...narrator, kind: '对白', name: '陆宁' }]);
  dialogue.stage([], [reveal]);
  dialogue.finish(dialogue.line(1, [narrator])[0]!);
  expect(other.book.plot).toBeUndefined();
});

it('新关系优先，回听不引用未来章节，序号不明时只信上一章链接', () => {
  const n = novel();
  const link = (text: string): PlotFact => ({ kind: '关系变化', text, evidence: '0.0', pair: ['林雪', '陆宁'] });
  recordPlot(n.book, { ...first, page: 'p4', number: 4 }, link('林雪与陆宁决裂'), 'a');
  recordPlot(n.book, first, link('林雪与陆宁结盟'), 'b');
  expect(after(n, 3).story).toEqual([{ kind: '关系变化', text: '林雪与陆宁结盟' }]);
  expect(after(n, 5).story).toEqual([{ kind: '关系变化', text: '林雪与陆宁决裂' }]);
  expect(after(n, 1).story).toEqual([]);
  expect(after(n, 5, '张明到了。').story).toEqual([]);
  const unnamed = (previous?: string) => new Scene({ ...n, page: 'p5', chapter: { previous } }, ['陆宁来访。']);
  expect(unnamed().input(0, true).input.story).toEqual([]);
  expect(unnamed('p1').input(0, true).input.story?.[0]?.text).toBe('林雪与陆宁结盟');
});

it('真名只用于揭示后的消歧，不合并两个已配音角色，不恢复用户移除的别名', () => {
  const n = novel();
  const add = (name: string, aliases: string[]) => changeBook(n.book, { type: 'role', name, aliases, voice: XIAOHE_V2 });
  add('林雪', []);
  recordPlot(n.book, first, reveal, 'secret-evidence');
  const input = after(n);
  expect(input.people).toEqual([{ name: '林雪', aliases: ['夜莺'] }]);
  expect(JSON.stringify(input)).not.toMatch(/secret-evidence|bigtts|p1|signature/);
  expect(n.book.roles[3]?.aliases).toEqual([]);
  expect(after(n, 1).people).toEqual([]);
  add('林雪', ['夜莺']);
  add('林雪', []);
  expect(after(n).people).toEqual([]);
  add('夜莺', []);
  expect(after(n).people).toEqual([{ name: '夜莺', aliases: [] }]);
});

it('右键选区、无痕会话和暂停记忆的档案不读写剧情', () => {
  for (const temp of [true, false]) {
    const n = novel();
    if (temp) n.page = '';
    else n.book.plot = { chapters: [], paused: true, revision: 1 };
    const scene = new Scene(n, [note.text]);
    expect(scene.input(0, true).input.story).toBeUndefined();
    scene.stage([], [note]);
    expect(scene.finish(scene.line(0, [narrator])[0]!)).toBe(false);
    expect(n.book.plot?.chapters.length ?? 0).toBe(0);
  }
});

it('剧情结盟和决裂按实际原文匹配，不把旧的朋友关系传入决裂后的分析', () => {
  const fact = { type: '关系变化', title: '决裂', subject: '林雪', value: '陆宁', evidence: '0.0' };
  const parse = (text: string) => verifyPlot([fact], split(text, 0), [narrator]);
  for (const text of ['林雪与陆宁结盟。', '他们决裂了。', '有人说林雪与陆宁决裂。', '林雪与陆宁并未决裂。'])
    expect(parse(text)).toEqual([]);
  const n = novel();
  for (const name of ['林雪', '陆宁']) changeBook(n.book, { type: 'role', name, voice: XIAOHE_V2, aliases: [] });
  n.book.relations = [{ from: 'r3', to: 'r4', title: '朋友', mark: 'p' }];
  recordPlot(n.book, first, parse('林雪与陆宁决裂了。')[0]!, 's');
  expect(after(n, 2, '林雪遇到陆宁。').links).toEqual([]);
  expect(n.book.relations).toHaveLength(1);
});

it('同页分章不会因跳到末尾后重读而提前揭示身份，不同书不会共用剧情', () => {
  const n = novel();
  const texts = ['第一章', '夜莺走进雾里。', '第二章', '夜莺的真名是林雪。', '第三章', '夜莺再次现身。'];
  const s = new Scene(n, texts);
  s.stage([], [{ ...reveal, evidence: '3.0' }]);
  s.finish(s.line(3, [narrator])[0]!);
  expect(new Scene(n, texts).input(1, true).input.story).toEqual([]);
  expect(new Scene(n, texts).input(5, true).input.story?.[0]?.text).toBe(reveal.text);
  expect(new Scene(novel(), texts).input(5, true).input.story).toEqual([]);
});

it('长章节压缩摘要，旧人物的重要事件可按当前姓名召回，控制请求长度', () => {
  const n = novel();
  for (let i = 0; i < 30; i++)
    recordPlot(n.book, first, { ...note, text: '第' + i + '次进城', evidence: i + '.0' }, 's' + i);
  recordPlot(n.book, first, { ...note, kind: '事件', text: '陆宁丢失了密信', actor: '陆宁', evidence: '30.0' }, 's30');
  const notes = n.book.plot!.chapters[0]!.notes;
  expect(notes).toHaveLength(4);
  expect(recap(notes)).toMatch(/^第0次进城.*第29次进城$/);
  for (let i = 2; i < 11; i++)
    recordPlot(n.book, { ...first, number: i, page: 'p' + i }, { ...note, text: '山中有雾' + i }, 'm');
  expect(after(n, 12).story).toEqual([{ kind: '摘要', text: '山中有雾10' }, { kind: '事件', text: '陆宁丢失了密信' }]);
});

it.each(['openai', 'deepseek'] as const)('%s 共用一次标注请求，剧情只从本批证据提取', async (provider) => {
  const n = novel();
  const batch = new Scene(n, ['夜莺的真名是林雪。']).input(0, true).input;
  const content = JSON.stringify({ labels: [{ id: '0.0', tone: '自然' }], facts: [clue] });
  const data = provider === 'openai' ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] }
    : { choices: [{ finish_reason: 'stop', message: { content } }] };
  const fetcher = vi.fn().mockResolvedValue(Response.json(data));
  vi.stubGlobal('fetch', fetcher);
  const result = await analyzeBatch({ provider, model: 'mock', key: 'mock', allowed: true }, batch, new AbortController().signal);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]![1].body).toContain('身份揭示');
  expect(result.facts).toEqual([]);
  expect(result.plot).toEqual([{ ...reveal, evidence: '0.0' }]);
});
