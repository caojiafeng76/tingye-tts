import { beforeEach, expect, it, vi } from 'vitest';
import background from '../entrypoints/background.ts';
import type { ToBackground } from '../lib/messages.ts';
import { pageKey, readingMark } from '../lib/progress.ts';

type Listener = (msg: ToBackground, sender: { tab: { id: number; incognito?: boolean }; url?: string }, reply: (res: unknown) => void) => void;
const { listen, removed, create, send, command, toTab, storage } = vi.hoisted(() => ({
  listen: vi.fn<(fn: Listener) => void>(),
  removed: vi.fn<(fn: (id: number) => void) => void>(),
  create: vi.fn<() => Promise<void>>(),
  send: vi.fn().mockResolvedValue(undefined),
  command: vi.fn<(fn: (command: string, tab: { id: number }) => Promise<void>) => void>(),
  toTab: vi.fn().mockResolvedValue(undefined),
  storage: vi.fn<(key: string | string[]) => Promise<object>>(),
}));
vi.mock('wxt/browser', () => {
  const event = { addListener: vi.fn() };
  return {
    browser: {
      runtime: {
        onInstalled: event, onMessage: { addListener: listen }, sendMessage: send,
        getURL: (url: string) => url, getContexts: async () => [],
      },
      storage: { onChanged: event, local: { get: storage } },
      offscreen: { createDocument: create },
      tabs: { onRemoved: { addListener: removed }, onUpdated: event, sendMessage: toTab },
      action: { onClicked: event }, contextMenus: { onClicked: event }, commands: { onCommand: { addListener: command } },
    },
  };
});

const start: ToBackground = { to: 'bg', type: 'start', texts: ['第一句', '第二句'], index: 0 };
const url = 'https://example.org/book';
function request(message: ToBackground, incognito = false) {
  return new Promise((resolve) => listen.mock.calls[0]![0](message, { tab: { id: 1, incognito }, url }, resolve));
}

let ready: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  storage.mockResolvedValue({ apiKey: 'test', cloudAllowed: true });
  background.main();
  create.mockReturnValue(new Promise<void>((resolve) => { ready = resolve; }));
});

it('只有正文自动续读，手动起点优先，选区和无痕窗口不读取和传递进度', async () => {
  const key = await pageKey(url);
  const mark = readingMark(['第一句', '第二句'], 1);
  storage.mockImplementation(async (arg) => Array.isArray(arg) ? { apiKey: 'test', cloudAllowed: true } : { readingProgress: [{ key, mark }] });
  ready();
  const message = { to: 'bg' as const, type: 'start' as const, texts: ['第一句', '第二句'], index: 0 };
  await request({ ...message, progress: 'resume' });
  await request({ ...message, progress: 'track' });
  await request(start);
  await request({ ...message, progress: 'resume' }, true);
  expect(send.mock.calls.map(([msg]) => [msg.index, msg.progressKey])).toEqual([[1, key], [0, key], [0, undefined], [0, undefined]]);
  expect(storage.mock.calls.filter(([k]) => typeof k === 'string')).toHaveLength(1);
});

it('升级前已有凭证但尚未同意云端朗读时，正文和试听都不会建立播放会话', async () => {
  storage.mockResolvedValue({ apiKey: 'old-key' });
  expect(await request(start)).toEqual({ ok: false, error: 'no-consent' });
  expect(await request({ to: 'bg', type: 'preview', text: '测试' })).toMatchObject({ ok: false });
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('播放快捷键只转发到当前标签页，不激活正文朗读或创建播放器', async () => {
  const shortcut = command.mock.calls[0]![0];
  for (const action of ['toggle-playback', 'previous-sentence', 'next-sentence']) {
    await shortcut(action, { id: 7 });
    expect(toTab).toHaveBeenLastCalledWith(7, { type: 'shortcut', action });
  }
  toTab.mockRejectedValueOnce(new Error('没有工具栏'));
  await shortcut('toggle-playback', { id: 9 });
  expect(create).not.toHaveBeenCalled();
});

it.each(['stop', 'pause', 'tabGone'] as const)('创建播放器期间收到 %s 时撤销未发送的朗读', async (action) => {
  const pending = request(start);
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  if (action === 'tabGone') removed.mock.calls[0]![0](1);
  else await request({ to: 'bg', type: 'control', action });
  ready();
  await pending;
  expect(send).not.toHaveBeenCalled();
});

it('创建播放器期间切句只发送最终选中的句子位置', async () => {
  const pending = request(start);
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  await request({ to: 'bg', type: 'seek', index: 1 });
  ready();
  await pending;
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'load', index: 1 }));
});

it('播放器尚未就绪时连续试听，只发送最后一个未取消的请求', async () => {
  const preview = (previewId: string) =>
    request({ to: 'bg', type: 'preview', previewId, text: '晨雾散了，我们出发吧。' });
  const first = preview('first');
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  const second = preview('second');
  await request({ to: 'bg', type: 'stopPreview', previewId: 'first' });
  ready();
  expect(await first).toMatchObject({ ok: false, error: '试听已取消' });
  await second;
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'preview', previewId: 'second' }));
});
