// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { send, save } = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue({ ok: false, error: '鉴权失败' }),
  save: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: { sendMessage: (msg: { type: string; settings?: unknown }) => msg.type === 'saveOptions' ? save(msg.settings) : send(msg) },
    commands: { getAll: async () => [
      { name: 'toggle-playback', description: '暂停 / 继续朗读', shortcut: 'Ctrl+Shift+Y' },
      { name: 'next-sentence', description: '朗读下一句', shortcut: '' },
    ] },
    storage: { local: { get: async () => ({}), set: save }, onChanged: { addListener: vi.fn() } },
  },
}));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  document.body.innerHTML = readFileSync('entrypoints/options/index.html', 'utf8');
  await import('../entrypoints/options/main.ts');
});
afterEach(() => vi.useRealTimers());

it('展示已自定义和未设置的快捷键，关闭和清空进度不修改其他设置', async () => {
  const remember = document.querySelector<HTMLInputElement>('#rememberProgress')!;
  expect(remember.checked).toBe(true);
  expect([...document.querySelectorAll('#shortcuts kbd')].map((el) => el.textContent)).toEqual(['Ctrl+Shift+Y', '未设置']);
  remember.click();
  expect(save).toHaveBeenCalledWith({ rememberProgress: false });
  send.mockResolvedValueOnce({ ok: true });
  document.getElementById('clearProgress')!.click();
  await vi.waitFor(() => expect(document.getElementById('progressStatus')!.textContent).toContain('已清空'));
  expect(send).toHaveBeenCalledWith({ to: 'bg', type: 'clearProgress' });
});

it('输入新密钥后立即试听，先保存且保留鉴权失败提示', async () => {
  vi.useFakeTimers();
  document.querySelector<HTMLInputElement>('#cloudAllowed')!.checked = true;
  const key = document.querySelector<HTMLInputElement>('#apiKey')!;
  key.value = 'invalid-key';
  key.dispatchEvent(new Event('input'));
  document.querySelector<HTMLButtonElement>('#preview')!.click();
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    type: 'preview', text: expect.any(String),
  }));
  expect(JSON.stringify(send.mock.calls)).not.toContain(key.value);
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ apiKey: key.value }));
  expect(save).toHaveBeenCalledBefore(send);
  expect(document.getElementById('status')!.textContent).toBe('鉴权失败');
});

it('离开设置页时立即保存，原来的定时任务不重复提交', async () => {
  vi.useFakeTimers();
  const rate = document.querySelector<HTMLSelectElement>('#rate')!;
  rate.value = '1.5';
  rate.dispatchEvent(new Event('change'));
  window.dispatchEvent(new Event('pagehide'));
  await vi.runAllTimersAsync();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ rate: 1.5 }));
  await vi.runAllTimersAsync();
  expect(save).toHaveBeenCalledOnce();
});

it('自动保存失败给出可见提示，下一次修改可以成功', async () => {
  vi.useFakeTimers();
  const key = document.getElementById('apiKey')!;
  save.mockRejectedValueOnce(new Error('写入失败'));
  key.dispatchEvent(new Event('input'));
  await vi.runAllTimersAsync();
  expect(document.getElementById('saveStatus')!.textContent).toContain('保存失败');
  key.dispatchEvent(new Event('input'));
  await vi.runAllTimersAsync();
  expect(document.getElementById('saveStatus')!.textContent).toBe('已保存');
});

it('未同意时不发送试听文字，清除凭证同时撤回授权并清除两种鉴权方式', async () => {
  const consent = document.querySelector<HTMLInputElement>('#cloudAllowed')!;
  expect(consent.checked).toBe(false);
  document.querySelector<HTMLInputElement>('#apiKey')!.value = 'key';
  document.getElementById('preview')!.click();
  expect(send).not.toHaveBeenCalled();
  consent.checked = true;
  document.getElementById('clearCredentials')!.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    apiKey: '', appId: '', accessToken: '', cloudAllowed: false,
  })));
});
