import { expect, type Page } from '@playwright/test';
import { test } from './extension.ts';
import { ALL_VOICES, XIAOHE_V2, DEFAULT_VOICE_ID } from '../../lib/voices.ts';

async function configure(page: Page, id = 'openai') {
  await page.locator('#provider').selectOption(id);
  await expect(page.locator('#analysisKey')).toHaveAttribute('placeholder', /填写/);
  await page.locator('#analysisKey').fill(id + '-offline');
  await page.locator('#analysisAllowed').check();
  await page.locator('#analysisSave').click();
  await expect(page.locator('#analysisStatus')).toContainText('已启用');
}

test('默认试听、普通朗读与小说角色均使用 2.0 接口', async ({ extension }) => {
  const { server } = extension;
  const settings = await extension.options();
  await configure(settings);
  await expect(settings.locator('#voiceId')).toHaveValue(XIAOHE_V2);
  await expect(settings.locator('#voiceId optgroup[label*="2.0"] option')).toHaveCount(19);
  await settings.locator('#preview').click();
  await expect(settings.locator('#status')).toContainText('正在播放');
  await expect(settings.locator('#voiceId')).toHaveValue(DEFAULT_VOICE_ID);
  expect(server.calls[0]?.speaker).toBe(XIAOHE_V2);
  server.article = ['“过来，”林雪轻声说，“快看这里。”', '岸边的水渐渐涨了起来。'];
  server.hold = true;
  const reader = await extension.reader('/book/19/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls[1]?.speaker).toBe(XIAOHE_V2);
  expect(server.analyses).toHaveLength(0);
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.novelHint', 'read'))?.text).toContain('林雪');
  expect(server.calls[2]?.speaker).toMatch(/^zh_female_.*_uranus_bigtts$/);
  expect(server.calls[2]?.speaker).not.toBe(XIAOHE_V2);
  expect(server.calls[2]?.instructions).toEqual(['请用轻声的语气朗读。']);
  await reader.control('.manage');
  await reader.control('.cast summary');
  await expect.poll(async () => (await reader.control('.cast details div', 'read'))?.text).toContain('成功');
  await reader.control('.role', 'input', '林雪');
  await reader.control('.sound', 'input', DEFAULT_VOICE_ID);
  await reader.control('.apply');
  await expect.poll(async () => (await reader.control('.cast output', 'read'))?.text).toContain('已保存');
  await reader.control('.replay');
  await expect.poll(() => server.calls[3]?.speaker).toBe(DEFAULT_VOICE_ID);
  expect(server.calls[3]?.instructions).toEqual(['请用轻声的语气朗读。']);
});

test('一句三段，纠正锁定片段，重启跨章复用，同站不同书隔离', async ({ extension }) => {
  const { server } = extension;
  await configure(await extension.options());
  server.article = ['“别出声，”林雪低声说，“门外有人。”', '风从北边吹来，窗帘动了动。'];
  server.hold = true;
  const reader = await extension.reader('/book/17/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  expect(server.analyses).toHaveLength(0);
  await reader.control('.novel');
  await expect.poll(() => server.analyses.length).toBe(1);
  expect(server.analyses[0]?.auth).toBe('Bearer openai-offline');
  await expect.poll(() => server.calls.length).toBe(2);
  const voice = server.calls[1]!.speaker;
  expect(voice).not.toBe(server.calls[0]!.speaker);
  expect(server.calls[1]!.instructions).toEqual(['请用轻声的语气朗读。']);
  server.hold = false;
  server.finish(1);
  await expect.poll(() => server.calls.length).toBeGreaterThanOrEqual(4);
  expect(
    server.calls
      .slice(1, 4)
      .map((c) => c.text)
      .join(''),
  ).toBe(server.article[0]);
  expect(server.calls.slice(1, 4).map((c) => c.speaker)).toEqual([voice, server.calls[0]!.speaker, voice]);
  await reader.send({ type: 'shortcut', action: 'toggle-playback' });
  await reader.control('.manage');
  await reader.control('.role', 'input', '林雪');
  const chosen = ALL_VOICES[5]!;
  await reader.control('.sound', 'input', chosen.id);
  await reader.control('.aliases', 'input', '小雪');
  await reader.control('.apply');
  await expect.poll(async () => (await reader.control('.cast output', 'read'))?.text).toContain('已保存');
  await reader.control('.speaker', 'input', '配角男声');
  await reader.control('.replay');
  await expect.poll(async () => (await reader.control('.novelHint', 'read'))?.text).toContain('手动指定');
  await extension.restart();
  server.hold = true;
  const afterRestart = server.calls.length;
  const next = await extension.reader('/book/17/2');
  await next.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls[afterRestart]?.speaker).toBe(chosen.speaker);
  expect(server.analyses.at(-1)?.batch.people).toEqual([{ name: '林雪', aliases: ['小雪'] }]);
  const count = server.analyses.length;
  const other = await extension.reader('/book/18/1');
  await other.send({ type: 'activate', mode: 'page' });
  await expect
    .poll(async () => ({
      status: await other.toolbar(),
      mode: await other.control('.novel', 'read'),
      count: server.analyses.length,
    }))
    .toMatchObject({ status: { highlighted: server.article[0] }, mode: { text: '小说模式' }, count });
  await expect.poll(() => server.calls.at(-1)?.text).toBe(server.article[0]);
  expect(server.analyses.length).toBe(count);
});

test('只读选区，临时模式限定范围，切换分析服务与撤权', async ({ extension }) => {
  const { server } = extension;
  const options = await extension.options();
  await configure(options);
  await configure(options, 'deepseek');
  const reader = await extension.reader();
  await reader.select(1);
  await reader.send({ type: 'activate', mode: 'selection' });
  await expect.poll(() => server.calls.length).toBe(1);
  expect(server.analyses).toHaveLength(0);
  server.aiFault = 'hang';
  await reader.control('.novel');
  await expect.poll(() => server.analyses.length).toBe(1);
  expect(server.analyses[0]).toMatchObject({
    path: '/deepseek',
    auth: 'Bearer deepseek-offline',
    batch: { before: '', after: '', pieces: [{ text: server.article[1] }] },
  });
  await options.locator('#analysisClear').click();
  await expect.poll(() => server.analyses[0]?.response.destroyed).toBe(true);
  await options.reload();
  await expect(options.locator('#analysisAllowed')).not.toBeChecked();
  await options.locator('#listBooks').click();
  await expect(options.locator('#books')).toContainText('暂无');
  expect(server.analyses.length).toBe(1);
});

test('缺少编号时手动建档，没有分析凭证时可继续，删除档案后恢复普通朗读', async ({ extension }) => {
  const { server } = extension;
  server.hold = true;
  const reader = await extension.reader();
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.cast .apply', 'read'))?.visible).toBe(true);
  await reader.control('.cast input', 'input', '小城之夜');
  await reader.control('.cast .apply');
  await expect.poll(async () => (await reader.control('.novelSettings', 'read'))?.visible).toBe(true);
  expect(server.analyses).toHaveLength(0);
  const options = await extension.options();
  await options.locator('#clearProgress').click();
  await options.locator('#listBooks').click();
  await expect(options.locator('#books')).toContainText('小城之夜');
  options.once('dialog', (dialog) => dialog.accept());
  await options.locator('#books').getByRole('button', { name: '删除档案' }).click();
  await expect(options.locator('#books')).toContainText('暂无');
  await options.locator('#clearProgress').click();
  await expect(options.locator('#progressStatus')).toContainText('已清空');
  await extension.restart();
  const reopened = await extension.options();
  await reopened.locator('#listBooks').click();
  await expect(reopened.locator('#books')).toContainText('暂无');
  await expect(reopened.locator('#rate')).toHaveValue('2');
  await expect(reopened.locator('#apiKey')).toHaveValue('offline-test');
  expect(await extension.progress()).toBeNull();
  const ordinary = await extension.reader();
  await ordinary.send({ type: 'activate', mode: 'page' });
  await expect.poll(extension.progress).toBe(0);
  await expect.poll(async () => (await ordinary.control('.manage', 'read'))?.hidden).toBe(true);
  expect(server.analyses).toHaveLength(0);
});

test('无书号按域名和书名换档，暂停、重启、回看、关闭和切回原档', async ({ extension }) => {
  const { server } = extension;
  server.hold = true;
  const chapter = async (n: number) => {
    const reader = await extension.reader('/book/' + n);
    await reader.page.evaluate(n => { document.title = '夜航_第' + n + '章 风雨_阅读网'; }, n);
    await reader.send({ type: 'activate', mode: 'page' });
    await expect.poll(async () => (await reader.toolbar())?.play).toBe('暂停');
    return reader;
  };
  const first = await chapter(99);
  await first.control('.novel');
  await expect.poll(async () => (await first.control('.changeArchive', 'read'))?.visible).toBe(true);
  const current = await chapter(100);
  await current.control('.changeArchive');
  await expect.poll(async () => (await current.control('.cast select', 'read'))?.text).toContain('夜航（当前）');
  const id = (await current.control('.cast select', 'read'))!.value;
  await current.control('.cancel');
  await current.control('.play');
  await expect.poll(async () => (await current.toolbar())?.play).toBe('播放');
  await current.control('.changeArchive');
  await expect.poll(async () => (await current.control('.cast .apply', 'read'))?.disabled).toBe(true);
  await current.control('.cast select', 'input', '');
  await current.control('.cast input', 'input', '新配音');
  await current.control('.cast .apply');
  await expect.poll(async () => (await current.control('.cast', 'read'))?.hidden).toBe(true);
  await current.control('.manage');
  expect((await current.control('.cast strong', 'read'))?.text).toBe('新配音');
  expect((await current.toolbar())?.play).toBe('播放');
  const count = server.calls.length;
  await current.control('.play');
  await expect.poll(() => server.calls[count]?.text).toBe(server.article[0]);
  await extension.restart();
  const old = await chapter(99);
  await old.control('.manage');
  expect((await old.control('.cast strong', 'read'))?.text).toBe('新配音');
  await old.control('.novel');
  await expect.poll(async () => (await old.control('.novel', 'read'))?.text).toBe('小说模式');
  const next = await chapter(101);
  expect((await next.control('.novel', 'read'))?.text).toBe('小说模式');
  await next.control('.novel');
  await expect.poll(async () => (await next.control('.changeArchive', 'read'))?.visible).toBe(true);
  await next.send({ type: 'shortcut', action: 'next-sentence' });
  await expect.poll(() => server.calls.at(-1)?.text).toBe(server.article[1]);
  await next.control('.changeArchive');
  await expect.poll(async () => (await next.control('.cast select', 'read'))?.text).toContain('新配音（当前）');
  await next.control('.cast select', 'input', id);
  const before = server.calls.length;
  await next.control('.cast .apply');
  await expect.poll(async () => (await next.control('.cast', 'read'))?.hidden).toBe(true);
  await expect.poll(() => server.calls[before]?.text).toBe(server.article[1]);
  const later = await chapter(102);
  await later.control('.manage');
  expect((await later.control('.cast strong', 'read'))?.text).toBe('夜航');
});

test('默认文档跨重启保留，无书名直接用，换书独立记忆，换站同名先确认', async ({ extension }) => {
  extension.server.hold = true;
  const title = '特种兵在都市';
  const open = async (path: string, name: string, otherSite = false) => {
    const reader = await extension.reader(path, otherSite ? 'localhost' : '127.0.0.1');
    await reader.page.evaluate(name => { document.title = name + ' 第128章'; }, name);
    await reader.send({ type: 'activate', mode: 'page' });
    await expect.poll(async () => (await reader.control('.novel', 'read'))?.disabled).toBe(false);
    return reader;
  };
  const active = (reader: Awaited<ReturnType<typeof open>>, name: string) =>
    expect.poll(async () => (await reader.control('.changeArchive span', 'read'))?.text).toBe(name);
  const first = await open('/book/1/1', title);
  await first.control('.novel');
  await active(first, title);
  const settings = await extension.options();
  await settings.locator('#listBooks').click();
  const card = settings.locator('.book').filter({ hasText: title });
  const id = await card.locator('.set-default').evaluate(el => el.closest('article')!.dataset.id!);
  await card.getByRole('button', { name: '设为默认文档' }).click();
  await expect(card.locator('.default-badge')).toBeVisible();
  await extension.restart();

  const unknown = await open('/article', '');
  await unknown.control('.novel');
  await active(unknown, title);
  await unknown.control('.changeArchive');
  await expect.poll(async () => (await unknown.control('.cast .apply', 'read'))?.text).toBe('本页使用此档案');
  await unknown.control('.cast .cancel');

  const other = await open('/book/2/1', '三体');
  await other.control('.novel');
  await expect.poll(async () => (await other.control('.cast select', 'read'))?.value).toBe('');
  expect((await other.control('.cast input', 'read'))?.value).toBe('三体');
  await other.control('.cast .apply');
  await active(other, '三体');
  await active(await open('/book/2/2', '三体'), '三体');
  await active(await open('/book/2/1', '三体'), '三体');

  const same = await open('/book/3/1', title, true);
  await same.control('.novel');
  await expect.poll(async () => (await same.control('.cast select', 'read'))?.value).toBe(id);
  await same.control('.cast', 'escape');
  const retry = await open('/book/3/2', title, true);
  expect((await retry.control('.novel', 'read'))?.text).toBe('小说模式');
  await retry.control('.novel');
  await expect.poll(async () => (await retry.control('.cast select', 'read'))?.value).toBe(id);
  await retry.control('.cast .apply');
  await active(retry, title);
  await active(await open('/book/3/3', title, true), title);

  const after = await extension.options();
  await after.locator('#listBooks').click();
  await expect(after.locator('.book')).toHaveCount(2);
  const original = after.locator('.book').filter({ hasText: title });
  await expect(original.locator('.default-badge')).toBeVisible();
  const second = after.locator('.book').filter({ hasText: '三体' });
  await second.locator('.set-default').click();
  await expect(second.locator('.default-badge')).toBeVisible();
  await expect(original.locator('.default-badge')).toBeHidden();
  await second.getByRole('button', { name: '取消默认' }).click();
  await expect(after.locator('.default-badge:visible')).toHaveCount(0);
  const fallback = await open('/book/unknown', '');
  await fallback.control('.novel');
  await expect.poll(async () => (await fallback.control('.cast select', 'read'))?.visible).toBe(true);
});

test('分析异常不阻断播放，窄屏深色面板可关闭', async ({ extension }) => {
  const { server } = extension;
  await configure(await extension.options());
  server.aiFault = 'invalid';
  server.hold = true;
  const reader = await extension.reader('/book/32/2');
  await reader.page.setViewportSize({ width: 360, height: 640 });
  await reader.page.emulateMedia({ colorScheme: 'dark' });
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.novelHint', 'read'))?.text).toContain('旁白');
  expect(server.calls.at(-1)?.speaker).toBe(server.calls[0]?.speaker);
  await reader.control('.changeArchive');
  await expect.poll(async () => (await reader.control('.cast select', 'read'))?.visible).toBe(true);
  await reader.control('.cast', 'escape');
  expect((await reader.control('.cast', 'read'))?.visible).toBe(false);
  await reader.control('.manage');
  expect((await reader.control('.cast', 'read'))?.visible).toBe(true);
  await reader.control('.cast', 'escape');
  expect((await reader.control('.cast', 'read'))?.visible).toBe(false);
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.manage', 'read'))?.hidden).toBe(true);
});

test('档案列表原地改名，停用时可新建、搜索、试听和管理角色，跨章沿用', async ({ extension }) => {
  const { server } = extension;
  const settings = await extension.options();
  await configure(settings);
  server.hold = true;
  const reader = await extension.reader('/book/66/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.novel', 'read'))?.text).toBe('关闭小说');
  await reader.control('.novel');
  await expect.poll(async () => (await reader.control('.novel', 'read'))?.text).toBe('小说模式');
  await extension.restart();
  const options = await extension.options();
  const books = options.locator('#books');
  const btn = (name: string) => books.getByRole('button', { name, exact: true });
  await options.locator('#listBooks').click();
  await expect(books).toContainText('已关闭');
  const title = await books.locator('.book-title').innerText();
  await btn('改名').click();
  await books.getByLabel('档案名称').fill('   ');
  await btn('保存名称').click();
  await expect(books).toContainText('请填写');
  await btn('取消').click();
  await expect(books.locator('.book-title')).toHaveText(title);
  await btn('改名').click();
  await books.getByLabel('档案名称').fill(' 雾港来信 ');
  await btn('保存名称').click();
  await expect(books.locator('.book-title')).toHaveText('雾港来信');
  await btn('角色管理').click();
  const novelCalls = server.calls.length;
  const analyses = server.analyses.length;
  const chosen = ALL_VOICES[10]!;
  await btn('新建角色').click();
  await books.getByLabel('角色姓名').fill('林雪');
  await books.getByLabel('别名', { exact: true }).fill('小雪，阿雪');
  await books.getByLabel('角色音色').selectOption(chosen.id);
  await btn('保存角色').click();
  const search = books.getByRole('searchbox');
  const rows = books.locator('.role-row:visible');
  await expect(rows).toHaveCount(1);
  for (const name of ['小雪', '阿雪', '林雪']) {
    await search.fill(name);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(chosen.name);
  }
  await search.fill('沈月');
  await expect(books.getByText(/没有匹配/)).toBeVisible();
  await search.clear();
  await expect(rows).toHaveCount(4);
  await btn('新建角色').click();
  await books.getByLabel('角色姓名').fill('小雪');
  await books.getByLabel('角色音色').selectOption(XIAOHE_V2);
  await btn('保存角色').click();
  await expect(books).toContainText('已被其他角色使用');
  await btn('取消').click();
  const narrator = rows.filter({ hasText: '旁白' });
  await narrator.getByText('编辑').click();
  await expect(books.getByLabel('别名', { exact: true })).toBeHidden();
  await books.getByLabel('角色音色').selectOption(ALL_VOICES[2]!.id);
  await btn('取消').click();
  await expect(narrator).toContainText('小何 2.0');
  expect(server.calls).toHaveLength(novelCalls);
  const snow = rows.filter({ hasText: '林雪' });
  await options.locator('#cloudAllowed').uncheck();
  await snow.getByText('试听').click();
  await expect(snow).toContainText('允许云端朗读');
  await options.locator('#apiKey').clear();
  await options.locator('#cloudAllowed').check();
  await snow.getByText('试听').click();
  await expect(snow).toContainText('语音凭证');
  expect(server.calls).toHaveLength(novelCalls);
  await options.locator('#apiKey').fill('offline-test');
  server.hold = false;
  server.fault = 'invalid-audio';
  await snow.getByText('试听').click();
  await expect(snow).toContainText('无法解码');
  server.fault = undefined;
  await expect(snow).toContainText(chosen.name);
  await options.reload();
  await options.locator('#listBooks').click();
  await expect(books).toContainText('已关闭');
  await expect(books.locator('.book-title')).toHaveText('雾港来信');
  await btn('角色管理').click();
  await expect(snow).toContainText('小雪、阿雪');
  expect(server.analyses).toHaveLength(analyses);
  await options.setViewportSize({ width: 736, height: 820 });
  expect(await books.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await options.setViewportSize({ width: 360, height: 640 });
  await options.emulateMedia({ colorScheme: 'dark' });
  await snow.getByText('编辑').click();
  expect(await books.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await books.getByLabel('别名', { exact: true }).fill('小雪');
  await btn('保存角色').click();
  await expect(snow.locator('.role-aliases')).toHaveText('小雪');
  server.article = ['“快看。”林雪说。'];
  server.hold = true;
  const count = server.calls.length;
  const next = await extension.reader('/book/66/2');
  await next.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls[count]?.speaker).toBe(DEFAULT_VOICE_ID);
  await next.control('.novel');
  await expect.poll(() => server.calls[count + 1]?.speaker).toBe(chosen.speaker);
  await next.control('.manage');
  expect((await next.control('.cast strong', 'read'))?.text).toBe('雾港来信');
  expect(server.analyses.at(-1)?.batch.people).toContainEqual({ name: '林雪', aliases: ['小雪'] });
});

test('档案试听可切换、停止及复用缓存，手动恢复后同一句中已预取的对白换声', async ({ extension }) => {
  const { server } = extension;
  const options = await extension.options();
  await configure(options);
  server.longLine = '“别出声，”';
  server.article = ['“别出声，”林雪低声说，“门外有人。”', '风吹开了窗。'];
  const reader = await extension.reader('/book/85/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBeGreaterThan(0);
  await reader.control('.novel');
  const lastLine = () => server.calls.filter((c) => c.text === '“门外有人。”');
  await expect.poll(() => lastLine().length).toBe(1);
  const original = lastLine()[0]!.speaker;
  const analyses = server.analyses.length;
  const books = options.locator('#books');
  await options.bringToFront();
  await options.locator('#listBooks').click();
  await books.locator('.manage').click();
  const snow = books.locator('.role-row').filter({ hasText: '林雪' });
  const current = snow.locator('.book-actions > .listen').first();
  const sample = '晨雾散了，我们出发吧。';
  const samples = () => server.calls.filter((c) => c.text === sample);
  server.hold = true;
  await current.click();
  await expect.poll(() => samples()[0]?.speaker).toBe(original);
  const play = async () => (await reader.toolbar())?.play;
  await expect.poll(play).toBe('播放');
  expect((await reader.control('.novelHint', 'read'))?.text).toContain('林雪');
  await snow.getByText('编辑').click();
  const chosen = ALL_VOICES[6]!;
  const sound = books.getByLabel('角色音色');
  await sound.selectOption(chosen.id);
  await expect.poll(() => samples()[0]?.response.destroyed).toBe(true);
  expect(samples()).toHaveLength(1);
  const candidate = books.locator('.role-editor .listen');
  await candidate.click();
  await expect.poll(() => samples().length).toBe(2);
  server.hold = false;
  await current.click();
  await expect.poll(() => samples()[1]?.response.destroyed).toBe(true);
  await expect(current).toHaveText('停止试听');
  await candidate.click();
  await expect(candidate).toHaveText('停止试听');
  await expect(current).toHaveText('试听');
  await expect(candidate).toHaveText('试听备选');
  expect(await play()).toBe('播放');
  expect(samples().map((s) => s.speaker)).toEqual([original, chosen.id, original, chosen.id]);
  expect(samples().every((s) => !s.instructions?.length)).toBe(true);
  await candidate.click();
  await expect(candidate).toHaveText('停止试听');
  await candidate.click();
  await expect(candidate).toHaveText('试听备选');
  expect(await play()).toBe('播放');
  await books.getByText('取消', { exact: true }).click();
  await snow.getByText('编辑').click();
  await expect(sound).toHaveValue(original);
  await sound.selectOption(chosen.id);
  await candidate.click();
  await expect(candidate).toHaveText('停止试听');
  await books.getByText('保存角色').click();
  await expect(snow.locator('.role-voice')).toHaveText(chosen.name);
  await expect(options.locator('#voiceId')).toHaveValue(DEFAULT_VOICE_ID);
  expect(await play()).toBe('播放');
  await current.click();
  await expect(current).toHaveText('停止试听');
  await books.getByText('收起角色').click();
  expect(await play()).toBe('播放');
  expect(samples()).toHaveLength(4);
  expect(server.analyses).toHaveLength(analyses);
  expect(lastLine()).toHaveLength(1);
  await reader.send({ type: 'shortcut', action: 'toggle-playback' });
  await expect.poll(play).toBe('暂停');
  await expect.poll(() => lastLine().map((c) => c.speaker)).toEqual([original, chosen.id]);
  expect(server.calls.filter((c) => c.text === '“别出声，”').map((c) => c.speaker)).toEqual([original]);
  expect(server.calls.filter((c) => c.text === '林雪低声说，').map((c) => c.speaker)).toEqual([XIAOHE_V2]);
  await reader.control('.manage');
  await reader.control('.role', 'input', '林雪');
  expect((await reader.control('.sound', 'read'))?.value).toBe(chosen.id);
});

test('播放中从档案改名、换声不打断当前片段，过期表单保留用户输入并提示冲突', async ({ extension }) => {
  const { server } = extension;
  const options = await extension.options();
  const other = await extension.options();
  await configure(options);
  server.longLine = '“别出声，”';
  server.article = ['“别出声，”林雪低声说，“门外有人。”'];
  const reader = await extension.reader('/book/86/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBeGreaterThan(0);
  await reader.control('.novel');
  const lastLine = () => server.calls.filter((c) => c.text === '“门外有人。”');
  await expect.poll(() => lastLine().length).toBe(1);
  const original = lastLine()[0]!.speaker;
  const chosen = ALL_VOICES[6]!;
  await reader.control('.manage');
  await expect.poll(async () => (await reader.control('.role', 'read'))?.value).toBe('林雪');
  await options.bringToFront();
  await options.locator('#listBooks').click();
  await options.locator('#books .rename').click();
  await options.getByLabel('档案名称').fill('新书名');
  await options.getByText('保存名称').click();
  await expect.poll(async () => (await reader.control('.cast strong', 'read'))?.text).toBe('新书名');
  for (const page of [options, other]) {
    await page.bringToFront();
    if (page === other) await page.locator('#listBooks').click();
    await page.locator('#books .manage').click();
    await page.locator('.role-row').filter({ hasText: '林雪' }).getByText('编辑').click();
    await page.getByLabel('角色音色').selectOption(page === options ? chosen.id : ALL_VOICES[7]!.id);
  }
  await options.bringToFront();
  await options.getByText('保存角色').click();
  await expect.poll(() => lastLine().map((c) => c.speaker)).toEqual([original, chosen.id]);
  expect((await reader.toolbar())?.play).toBe('暂停');
  expect((await reader.control('.novelHint', 'read'))?.text).toContain('林雪');
  await expect.poll(async () => (await reader.control('.sound', 'read'))?.value).toBe(chosen.id);
  expect(server.calls.filter((c) => c.text === '“别出声，”')).toHaveLength(1);
  await other.bringToFront();
  await other.getByText('保存角色').click();
  await expect(other.locator('.role-editor')).toContainText('档案已变化');
  await expect(other.getByLabel('角色音色')).toHaveValue(ALL_VOICES[7]!.id);
  await other.getByText('取消', { exact: true }).click();
  await expect(other.locator('.role-row').filter({ hasText: '林雪' })).toContainText(chosen.name);
});

test('明示别名跨章保存，试听建议不换声，确认后使用试听的音色', async ({ extension }) => {
  const { server } = extension;
  await configure(await extension.options());
  server.hold = true;
  server.article = ['“快来这里。”林雪说。', '她打开了窗。', '风吹过湖面。', '林雪性格活泼。', '林雪的小名叫小雪。'];
  server.facts = (batch) =>
    batch.pieces
      .filter((p) => p.text.includes('性格') || p.text.includes('小名'))
      .map((p) => ({
        type: p.text.includes('性格') ? '特征' : '别名',
        subject: '林雪',
        title: '',
        value: p.text.includes('性格') ? '活泼' : '小雪',
        evidence: p.id,
      }));
  const reader = await extension.reader('/book/82/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  await reader.control('.novel');
  await expect.poll(() => server.calls.length).toBe(2);
  const original = server.calls[1]!.speaker;
  server.hold = false;
  server.finish(1);
  await expect
    .poll(async () => (await reader.control('.manage', 'read'))?.text, { timeout: 12000 })
    .toContain('换声建议');
  await expect.poll(async () => (await reader.toolbar())?.highlighted, { timeout: 10000 }).toBeUndefined();
  await reader.control('.manage');
  await reader.control('.role', 'input', '林雪');
  expect((await reader.control('.aliases', 'read'))?.value).toBe('小雪');
  expect((await reader.control('.accept', 'read'))?.disabled).toBe(true);
  await reader.control('.audition');
  await expect.poll(async () => (await reader.control('.accept', 'read'))?.disabled).toBe(false);
  const candidate = server.calls.at(-1)!.speaker;
  expect(candidate).not.toBe(original);
  expect((await reader.control('.sound', 'read'))?.value).toBe(original);
  await reader.control('.role', 'input', '旁白');
  await reader.control('.role', 'input', '林雪');
  expect((await reader.control('.accept', 'read'))?.disabled).toBe(true);
  await reader.control('.audition');
  await expect.poll(async () => (await reader.control('.accept', 'read'))?.disabled).toBe(false);
  await reader.control('.accept');
  await expect.poll(async () => (await reader.control('.cast output', 'read'))?.text).toContain('已保存');
  await extension.restart();
  server.article = ['“回家啦。”小雪说。'];
  const count = server.calls.length;
  const next = await extension.reader('/book/82/2');
  await next.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls[count]?.speaker).toBe(candidate);
  expect(server.analyses.at(-1)?.batch.people).toContainEqual({ name: '林雪', aliases: ['小雪'], profile: '活泼' });
});

test('亲属证据纠正早先的错配，设置页试听确认后跨章四句共用男声', async ({ extension }) => {
  const { server } = extension;
  const options = await extension.options();
  await configure(options);
  server.article = ['“你等我一下。”陆宁说。', '陆宁是林景的哥哥。'];
  server.facts = (batch) => batch.pieces.filter((p) => p.text.includes('哥哥')).map((p) => ({
    type: '关系', subject: '林景', value: '陆宁', title: '哥哥', evidence: p.id,
  }));
  server.labels = (batch) => batch.pieces.map((p) => p.text.startsWith('“') ? {
    id: p.id, tone: '自然', g: '女', m: true, l: '', s: 0, n: '陆宁', b: '明示',
    e: batch.pieces.find((q) => q.text.includes('陆宁'))?.id ?? 'after',
  } : { id: p.id, tone: '自然' });
  const reader = await extension.reader('/book/782/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBeGreaterThan(0);
  await reader.control('.novel');
  await expect.poll(() => server.calls.find((c) => c.text === '“你等我一下。”')?.speaker).toContain('_female_');
  await expect.poll(async () => (await reader.control('.manage', 'read'))?.text, { timeout: 12000 }).toContain('换声建议');
  await reader.control('.manage');
  await reader.control('.role', 'input', '陆宁');
  expect((await reader.control('.reason', 'read'))?.text).toContain('亲属关系确认角色为男');
  await options.bringToFront();
  await options.locator('#listBooks').click();
  await options.locator('#books .manage').click();
  const row = options.locator('.role-row').filter({ hasText: '陆宁' });
  await expect(row).toContainText('男（亲属关系）');
  await expect(row).toContainText('建议核对配音');
  const original = await row.locator('.role-voice').innerText();
  await row.getByText('编辑').click();
  await expect(row.getByLabel('锁定音色')).not.toBeChecked();
  await row.getByText('选用并试听').click();
  await expect.poll(() => server.calls.at(-1)?.text).toBe('晨雾散了，我们出发吧。');
  const selected = server.calls.at(-1)!.speaker;
  expect(selected).toContain('_male_');
  await expect(row.locator('.role-voice')).toHaveText(original);
  await expect(row.getByLabel('锁定音色')).toBeChecked();
  await row.getByLabel('角色性别').selectOption('男');
  await row.getByText('保存角色').click();
  await expect(row).toContainText('男（手动）');
  await expect(row).toContainText('音色已锁定');
  await expect(row).not.toContainText('建议核对配音');
  await extension.restart();
  const before = server.calls.length;
  const previous = server.analyses.length;
  server.article = ['陆宁说道：“天就要亮了。我们沿着小路走。前面有座桥。过桥后再停下。”'];
  const chapter = await extension.reader('/book/782/2');
  await chapter.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.slice(before).length, { timeout: 12000 }).toBeGreaterThanOrEqual(5);
  const calls = server.calls.slice(before);
  expect(calls.map((c) => c.text).join('')).toBe(server.article[0]);
  expect(calls.map((c) => c.speaker)).toEqual([XIAOHE_V2, selected, selected, selected, selected]);
  expect(server.analyses[previous]?.batch.people).toContainEqual({ name: '陆宁', aliases: [], gender: '男' });
  expect(server.analyses[previous + 1]?.batch.continuation).toBe('陆宁');
});

test('已听剧情跨章复用，暂停和清空不会删除角色或引用旧身份', async ({ extension }) => {
  const { server } = extension;
  const options = await extension.options();
  await configure(options);
  server.article = ['林雪赶到了雾港，林雪与陆宁结盟。', '夜莺的真名是林雪。'];
  server.facts = (batch) => batch.pieces.flatMap(({ id, text }) => text.includes('雾港') ? [
    { type: '摘要', subject: '林雪', title: '', value: '林雪赶到了雾港', evidence: id },
    { type: '关系变化', subject: '林雪', title: '结盟', value: '陆宁', evidence: id },
  ] : text.includes('真名') ? [
    { type: '身份揭示', subject: '夜莺', title: '的真名是', value: '林雪', evidence: id },
  ] : []);
  const first = await extension.reader('/book/891/1');
  await first.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBeGreaterThan(0);
  await first.control('.novel');
  await expect.poll(() => server.analyses.length).toBe(1);
  expect(server.analyses[0]!.batch.story).toEqual([]);
  await options.bringToFront();
  await options.locator('#listBooks').click();
  await options.locator('.plot-toggle').click();
  await expect(options.locator('.plot-summary')).toHaveText('林雪赶到了雾港');
  await expect(options.locator('.plot-notes')).toContainText('夜莺的真名是林雪', { timeout: 12000 });
  await expect(options.locator('.plot-notes')).toContainText('林雪与陆宁结盟');
  await expect(options.locator('.plot-chapter option')).toHaveCount(1);
  await extension.restart();
  server.article = ['夜莺在岸边等着陆宁。'];
  const read = async (page: string) => {
    const count = server.analyses.length;
    const chapter = await extension.reader('/book/891/' + page);
    await chapter.send({ type: 'activate', mode: 'page' });
    await expect.poll(() => server.analyses.length).toBeGreaterThan(count);
    return server.analyses[count]!.batch;
  };
  const next = await read('2');
  expect(next.story).toEqual([
    { kind: '摘要', text: '林雪赶到了雾港' },
    { kind: '身份揭示', text: '夜莺的真名是林雪' },
    { kind: '关系变化', text: '林雪与陆宁结盟' },
  ]);
  const settings = await extension.options();
  await settings.locator('#listBooks').click();
  await settings.locator('.plot-toggle').click();
  await settings.locator('.plot-pause').click();
  await expect(settings.locator('.plot-pause')).toHaveText('恢复记忆');
  expect((await read('3')).story).toBeUndefined();
  await settings.bringToFront();
  settings.once('dialog', (dialog) => dialog.accept());
  await settings.locator('.plot-clear').click();
  await expect(settings.locator('.plot-clear')).toBeDisabled();
  await settings.locator('.plot-pause').click();
  await expect(settings.locator('.plot-pause')).toHaveText('暂停记忆');
  await expect(settings.locator('.book-plot')).toContainText('还没有剧情记忆');
  await settings.locator('#books .manage').click();
  await expect(settings.locator('.role-row')).toHaveCount(3);
  expect((await read('4')).story).toEqual([]);
});

test('服务超过旧的六秒限制仍能恢复，首句旁白先合成，下一句用迟到的角色声', async ({ extension }) => {
  const { server } = extension;
  await configure(await extension.options());
  server.article = ['月光照在窗台上。', '“快来！”林雪说。'];
  server.aiFault = 'hang';
  server.hold = true;
  const reader = await extension.reader('/book/86/1');
  await reader.send({ type: 'activate', mode: 'page' });
  await expect.poll(() => server.calls.length).toBe(1);
  await reader.control('.novel');
  await expect.poll(() => server.analyses.length).toBe(1);
  const { response, batch } = server.analyses[0]!;
  expect(batch.pieces.map((p) => p.text)).toEqual([server.article[0], '“快来！”']);
  expect(batch.after).toContain('林雪说。');
  await expect.poll(() => server.calls[1]?.text, { timeout: 3000 }).toBe(server.article[0]);
  expect(server.calls[1]!.speaker).toBe(server.calls[0]!.speaker);
  // 语音加载保持挂起，刻意等到旧的 6 秒截止点之后才回复。
  await new Promise((resolve) => setTimeout(resolve, 6100));
  expect(response.destroyed).toBe(false);
  const labels = batch.pieces.map(({ id }, i) =>
    i === 1
      ? { id, tone: '急切', s: 0, n: '林雪', l: '', b: '明示', e: 'after', g: '女', m: true }
      : { id, tone: '自然' },
  );
  server.aiFault = undefined;
  response.end(
    JSON.stringify({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ labels, facts: [] }) }] }],
    }),
  );
  await expect.poll(async () => (await reader.control('.novelHint', 'read'))?.text).toContain('旁白');
  server.finish(1);
  await expect.poll(() => server.calls[2]?.text).toBe('“快来！”');
  expect(server.calls[2]!.speaker).not.toBe(server.calls[1]!.speaker);
  expect(server.analyses.map((r) => r.batch.pieces[0]?.id)).toEqual(['0.0', '2.0']);
});

test('独立试听小何不修改用户选择，重启后音色及倍速仍保留', async ({ extension }) => {
  const page = await extension.options();
  await page.locator('#voiceId').selectOption({ label: '云舟 2.0' });
  await page.locator('#previewDefault').click();
  await expect(page.locator('#status')).toContainText('试听成功');
  expect(extension.server.calls.at(-1)?.speaker).toBe(XIAOHE_V2);
  await extension.restart();
  const options = await extension.options();
  await expect(options.locator('#voiceId')).toHaveValue('zh_male_m191_uranus_bigtts');
  await expect(options.locator('#rate')).toHaveValue('2');
  await options.locator('#preview').click();
  await expect(options.locator('#status')).toContainText('正在播放');
  expect(extension.server.calls.at(-1)?.speaker).toBe('zh_male_m191_uranus_bigtts');
});
