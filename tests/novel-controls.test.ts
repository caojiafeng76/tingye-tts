// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { NovelControls } from '../entrypoints/content/novel.ts';
import { newBook, type Current } from '../lib/novel/core.ts';
import { ALL_VOICES, XIAOHE_V2 } from '../lib/voices.ts';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage: send } } }));

async function openWhileLoading() {
  const book = newBook('夜航', ['book'], XIAOHE_V2);
  send.mockResolvedValue({ book, keys: book.keys });
  const bar = document.createElement('div');
  const voice = document.createElement('select');
  document.body.replaceChildren(bar);
  bar.append(voice);
  const controls = new NovelControls(bar, voice, vi.fn(), vi.fn());
  const text = '“别出声。”';
  const sentences = [{ text, range: document.createRange() }];
  await controls.init(sentences, true);
  const { run } = (await controls.session(sentences))!;
  bar.querySelector<HTMLButtonElement>('.manage')!.click();
  const actor = { roleId: 'r3', name: '林雪', voice: ALL_VOICES[1]!.id, aliases: [] };
  const first: Current = {
    run, bookName: book.name, roles: [...book.roles, actor],
    part: { role: actor.name, id: '0.0', key: 'p', voice: actor.voice, text, tone: '轻声' },
  };
  const value = (selector: string) => bar.querySelector<HTMLSelectElement>(selector)!.value;
  return { controls, first, bar, value };
}

it('分析期间打开面板会在第一个片段确定时选中说话人，并同步设置页换声', async () => {
  const { controls, first, bar, value } = await openWhileLoading();
  controls.update(first);
  expect(value('.role')).toBe('林雪');
  expect(value('.sound')).toBe(first.part!.voice);
  expect(bar.querySelector('mark')?.textContent).toBe(first.part!.text);
  const next = structuredClone(first);
  next.roles[3]!.voice = ALL_VOICES[6]!.id;
  next.part!.role = '旁白';
  controls.update(next);
  expect(value('.role')).toBe('林雪');
  expect(value('.sound')).toBe(next.roles[3]!.voice);
});

it('等待首个片段期间用户已选择的备选声音不会被分析结果覆盖', async () => {
  const { controls, first, bar, value } = await openWhileLoading();
  const sound = bar.querySelector<HTMLSelectElement>('.sound')!;
  sound.value = ALL_VOICES[6]!.id;
  sound.dispatchEvent(new Event('change'));
  controls.update(first);
  expect(value('.role')).toBe('旁白');
  expect(value('.sound')).toBe(ALL_VOICES[6]!.id);
});
