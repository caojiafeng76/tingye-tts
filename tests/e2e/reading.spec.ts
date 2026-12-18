import { expect } from '@playwright/test';
import { test } from './extension.ts';

test('粘贴凭证后马上刷新仍能从本机读回新值', async ({ extension }) => {
  const page = await extension.options();
  await page.locator('#apiKey').fill('replacement-key');
  await page.reload();
  await expect(page.locator('#apiKey')).toHaveValue('replacement-key');
  expect(extension.server.calls).toHaveLength(0);
});

test('关闭授权会中断合成并阻止后续请求，清除凭证后刷新不会恢复', async ({ extension }) => {
  const { server } = extension;
  server.hold = true;
  const reader = await extension.reader();
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  const page = await extension.options();
  await page.locator('#cloudAllowed').uncheck();
  await expect.poll(() => server.calls[0]?.response.destroyed).toBe(true);
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(async () => (await reader.toolbar())?.message).toContain('允许云端朗读');
  await page.locator('#preview').click();
  await expect(page.locator('#status')).toContainText('允许云端朗读');
  expect(server.calls).toHaveLength(1);
  await page.locator('#clearCredentials').click();
  await expect(page.locator('#saveStatus')).toContainText('已清除');
  await page.reload();
  await expect(page.locator('#apiKey')).toHaveValue('');
  await expect(page.locator('#cloudAllowed')).not.toBeChecked();
});

test('首句尚未收完就能播放，切句、关页会中止原有 HTTP 流', async ({ extension }) => {
  const { server, progress } = extension;
  server.hold = true;
  const reader = await extension.reader();
  await reader.send({ type: 'activate', mode: 'auto' });
  await expect.poll(progress).toBe(0);
  expect(server.calls).toHaveLength(1);
  expect(server.calls[0]!.response.writableEnded).toBe(false);
  await reader.send({ type: 'shortcut', action: 'toggle-playback' });
  await expect.poll(async () => (await reader.toolbar())?.play).toBe('播放');
  await reader.send({ type: 'shortcut', action: 'next-sentence' });
  await expect.poll(progress).toBe(1);
  await expect.poll(async () => (await reader.toolbar())?.highlighted).toBe(server.article[1]);
  await expect.poll(() => server.calls[0]!.response.destroyed).toBe(true);
  expect(server.calls.map((c) => c.text)).toEqual(server.article.slice(0, 2));
  await reader.page.close();
  await expect.poll(() => server.calls[1]!.response.destroyed).toBe(true);
  expect(await progress()).toBe(1);
});

test('长文刷新后根据上下文恢复断点，连续播完后清除进度', async ({ extension }) => {
  const { server, progress } = extension;
  server.article = Array.from({ length: 250 }, (_, i) => '这是第' + (i + 1) + '段的正文。');
  server.hold = true;
  const reader = await extension.reader();
  await reader.select(248);
  await reader.send({ type: 'activate', mode: 'auto' });
  await expect.poll(progress).toBe(248);
  await reader.send({ type: 'activate', mode: 'auto' });
  await expect.poll(() => server.calls[0]!.response.destroyed).toBe(true);

  server.article.unshift('这里新增了一段前言。');
  await reader.page.reload();
  await reader.inject();
  await reader.send({ type: 'activate', mode: 'auto' });
  await expect.poll(progress).toBe(249);
  expect(server.calls[1]!.text).toBe(server.calls[0]!.text);
  await expect.poll(async () => (await reader.toolbar())?.progress).toBe('250 / 251');
  server.finish(1);
  await expect.poll(progress).toBe(250);
  server.finish(2);
  await expect.poll(progress).toBeNull();
  await expect.poll(async () => (await reader.toolbar())?.highlighted).toBeUndefined();
  expect(server.calls.map((c) => c.text)).toEqual([server.article[249], server.article[249], server.article[250]]);
});

test('新标签页接管朗读时取消旧请求，关闭旧页面不影响新会话', async ({ extension }) => {
  const { server, progress } = extension;
  server.hold = true;
  const first = await extension.reader();
  await first.send({ type: 'activate', mode: 'auto' });
  await expect.poll(progress).toBe(0);
  const second = await extension.reader();
  await second.select(1);
  await second.send({ type: 'activate', mode: 'auto' });
  await expect.poll(progress).toBe(1);
  await expect.poll(() => server.calls[0]!.response.destroyed).toBe(true);
  await first.page.close();
  await second.send({ type: 'shortcut', action: 'next-sentence' });
  await expect.poll(progress).toBe(2);
  expect(server.calls.map((c) => c.text)).toEqual(server.article);
});

test('丢失选区不发请求，有效选区只合成所选文字且不留断点', async ({ extension }) => {
  const reader = await extension.reader();
  await reader.send({ type: 'activate', mode: 'selection' });
  await expect.poll(async () => (await reader.toolbar())?.message).toContain('重新选择');
  expect(extension.server.calls).toHaveLength(0);
  await reader.select(1);
  await reader.send({ type: 'activate', mode: 'selection' });
  await expect.poll(() => extension.server.calls.length).toBe(1);
  await expect.poll(async () => (await reader.toolbar())?.play).toBe('播放');
  expect((await reader.toolbar())?.message).toBe('');
  expect(extension.server.calls.map((c) => c.text)).toEqual([extension.server.article[1]]);
  expect(await extension.progress()).toBeNull();
});

test('设置页实际读取四个命令，更换密钥后试听重新鉴权', async ({ extension }) => {
  const page = await extension.options();
  await expect(page.locator('#shortcuts kbd')).toHaveCount(4);
  await page.locator('#preview').click();
  await expect(page.locator('#status')).toHaveText('正在播放');
  await page.locator('#apiKey').fill('invalid-key');
  await page.locator('#preview').click();
  await expect(page.locator('#status')).toContainText('鉴权失败');
  expect(extension.server.calls).toHaveLength(2);
  await page.reload();
  await expect(page.locator('#apiKey')).toHaveValue('invalid-key');
});

test('接口响应被截断时停止，用户继续后重新请求同一句', async ({ extension }) => {
  const { server, progress } = extension;
  const reader = await extension.reader();
  server.fault = 'truncated';
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(async () => (await reader.toolbar())?.message).toContain('不完整');
  server.fault = undefined;
  server.hold = true;
  await reader.send({ type: 'shortcut', action: 'toggle-playback' });
  await expect.poll(() => server.calls.length).toBe(2);
  await expect.poll(progress).toBe(0);
  expect(server.calls.map((c) => c.text)).toEqual([server.article[0], server.article[0]]);
});

test('试听音频损坏时可原样重试，不重复使用无法解码的缓存', async ({ extension }) => {
  const page = await extension.options();
  const status = page.locator('#status');
  extension.server.fault = 'invalid-audio';
  await page.locator('#preview').click();
  await expect(status).toHaveClass('err');
  await expect(status).toContainText('无法解码');
  extension.server.fault = undefined;
  await page.locator('#preview').click();
  await expect(status).toHaveText('正在播放');
  expect(extension.server.calls).toHaveLength(2);
});
