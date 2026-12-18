// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import content from '../entrypoints/content/index.ts';
import type { ToolbarHandlers } from '../entrypoints/content/toolbar.ts';
import type { ToContent } from '../lib/messages.ts';

const { listen, send, toolbar, highlight, createToolbar } = vi.hoisted(() => ({
  listen: vi.fn<(handler: (msg: ToContent) => void) => void>(),
  send: vi.fn().mockResolvedValue({ ok: true }),
  toolbar: { setStatus: vi.fn(), setMessage: vi.fn(), destroy: vi.fn() },
  highlight: vi.fn(),
  createToolbar: vi.fn<(handlers: ToolbarHandlers) => unknown>(),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: { id: 'test', onMessage: { addListener: listen }, sendMessage: send },
    storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  },
}));
vi.mock('../entrypoints/content/toolbar.ts', () => ({ createToolbar }));
vi.mock('../entrypoints/content/highlight.ts', () => ({
  highlight, startScrollTracking: vi.fn(), stopScrollTracking: vi.fn(),
}));

it('选区丢失后清除旧朗读，不发送正文，也不让旧会话的停止消息覆盖提示', async () => {
  createToolbar.mockReturnValue(toolbar);
  document.body.innerHTML = '<p>不应上传的正文。</p><p>选中的文字。</p>';
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 100, 120, 20);
  const onInvalidated = vi.fn<(close: () => void) => void>();
  await content.main({ onInvalidated } as unknown as ContentScriptContext);
  const receive = listen.mock.calls[0]![0];
  const range = document.createRange();
  range.selectNodeContents(document.querySelectorAll('p')[1]!);
  document.getSelection()!.addRange(range);
  receive({ type: 'activate', mode: 'selection' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({
    to: 'bg', type: 'start', texts: ['选中的文字。'], index: 0,
  }));

  send.mockClear();
  document.getSelection()!.removeAllRanges();
  receive({ type: 'activate', mode: 'selection' });
  await vi.waitFor(() => expect(toolbar.setMessage).toHaveBeenCalledWith(expect.stringContaining('重新选')));
  receive({ type: 'playerState', state: { status: 'stopped', index: 0 } });
  expect(send.mock.calls).toEqual([[{ to: 'bg', type: 'control', action: 'stop' }]]);
  expect(toolbar.setStatus).toHaveBeenLastCalledWith('idle', 0, 0);
  expect(highlight).toHaveBeenLastCalledWith(null);
  onInvalidated.mock.calls[0]![0]();
});

it('正文起读请求恢复进度，快捷键与从头按钮使用实际续读位置，关闭后不响应', async () => {
  vi.clearAllMocks();
  createToolbar.mockReturnValue(toolbar);
  document.body.innerHTML = '<p>第一句话。</p><p>第二句话。</p><p>第三句话。</p>';
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 100, 120, 20);
  const onInvalidated = vi.fn();
  await content.main({ onInvalidated } as unknown as ContentScriptContext);
  const receive = listen.mock.calls[0]![0];
  receive({ type: 'activate', mode: 'auto' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', progress: 'resume' })));
  receive({ type: 'playerState', state: { status: 'playing', index: 1 } });
  expect(toolbar.setStatus).toHaveBeenLastCalledWith('playing', 1, 3);
  send.mockClear();
  receive({ type: 'shortcut', action: 'toggle-playback' });
  receive({ type: 'shortcut', action: 'toggle-playback' });
  receive({ type: 'shortcut', action: 'next-sentence' });
  receive({ type: 'shortcut', action: 'next-sentence' });
  receive({ type: 'shortcut', action: 'previous-sentence' });
  createToolbar.mock.calls[0]![0].onRestart();
  expect(send.mock.calls.map(([msg]) => msg.action ?? msg.index)).toEqual(['pause', 'resume', 2, 1, 0]);
  createToolbar.mock.calls[0]![0].onClose();
  send.mockClear();
  receive({ type: 'shortcut', action: 'toggle-playback' });
  expect(send).not.toHaveBeenCalled();
});
