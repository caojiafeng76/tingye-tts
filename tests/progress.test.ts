import { beforeEach, expect, it, vi } from 'vitest';
import { pageKey, readingMark, resumeIndex } from '../lib/progress.ts';
import { clearProgress, readProgress, saveProgress } from '../lib/progress-store.ts';
import { loadSettings, migrateSettings, saveSettings, settingsChanged } from '../lib/settings.ts';
import { unseal, seal } from '../lib/protected-data.ts';

vi.mock('../lib/local-key.ts', () => {
  const key = crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { localKey: () => key };
});

const store: Record<string, unknown> = {};
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      async get(key: string | string[]) { return Array.isArray(key) ? { ...store } : { [key]: store[key] }; },
      async set(data: object) { Object.assign(store, data); },
      async remove(key: string) { delete store[key]; },
    } },
  },
}));
beforeEach(async () => {
  await clearProgress();
  for (const key of Object.keys(store)) delete store[key];
});

it('升级后凭证在本机加密，保留原有鉴权方式且不替用户同意', async () => {
  Object.assign(store, { apiKey: 'secret-key', appId: 'private-id', accessToken: 'private-token', authMode: 'appToken' });
  await migrateSettings();
  expect(JSON.stringify(store)).not.toMatch(/secret-key|private-id|private-token/);
  expect(await loadSettings()).toMatchObject({ apiKey: 'secret-key', appId: 'private-id', accessToken: 'private-token', authMode: 'appToken', cloudAllowed: false });
  await saveSettings({ apiKey: 'new-secret' });
  expect((await loadSettings()).apiKey).toBe('new-secret');
  expect(JSON.stringify(store)).not.toContain('new-secret');
});

it('相同输入使用不同随机数，密文无法跨字段替换', async () => {
  const first = await seal('apiKey', 'secret');
  expect(await seal('apiKey', 'secret')).not.toEqual(first);
  await expect(unseal('accessToken', first)).rejects.toThrow();
});

it('忽略普通文内锚点，区分查询参数和单页应用路由', async () => {
  const url = 'https://example.org/book?chapter=3';
  const key = await pageKey(url);
  expect(await pageKey(url + '#section2')).toBe(key);
  expect(await pageKey(url + '0')).not.toBe(key);
  expect(await pageKey(url + '#/b')).not.toBe(await pageKey(url + '#/a'));
  expect(await pageKey(url + '#!b')).not.toBe(await pageKey(url + '#!a'));
});

it('万句长文在断点前增删段落仍能定位，原句消失时放弃旧位置', () => {
  const texts = Array.from({ length: 10000 }, (_, i) => `文章正文第${i + 1}句话。`);
  const mark = readingMark(texts, 8765);
  expect(resumeIndex(texts, mark)).toBe(8765);
  expect(resumeIndex(['开篇', ...texts], mark)).toBe(8766);
  expect(resumeIndex(texts.slice(10), mark)).toBe(8755);
  texts.splice(8765, 1);
  expect(resumeIndex(texts, mark)).toBeUndefined();
});

it('重复句子依靠上下文区分，无法消除歧义时不猜测', () => {
  const mark = readingMark(['开头', '重复句', '结尾'], 1);
  expect(resumeIndex(['重复句', '开头', '重复句', '结尾'], mark)).toBe(2);
  expect(resumeIndex(['重复句', '其他', '重复句'], mark)).toBeUndefined();
});

it('本机进度中没有网址和原文，快速跨页写入、读完、清空按顺序执行', async () => {
  const url = 'https://example.org/path?private=query';
  const key = await pageKey(url);
  const mark = readingMark(['正文内容', '敏感文本'], 1);
  const writes = [saveProgress({ key, mark }), saveProgress({ key: 'b', mark })];
  expect(await readProgress(key)).toEqual(mark);
  await Promise.all(writes);
  expect(JSON.stringify(store)).not.toMatch(/private|example|正文内容|敏感文本/);
  expect(settingsChanged(store)).toBe(false);
  expect(settingsChanged({ ...store, rate: 2 })).toBe(true);
  await saveProgress({ key, mark: null });
  expect(await readProgress(key)).toBeUndefined();
  expect(await readProgress('b')).toEqual(mark);
  await Promise.all([saveProgress({ key, mark }), clearProgress()]);
  expect(await readProgress(key)).toBeUndefined();
  expect(await readProgress('b')).toBeUndefined();
});

it('只保留最近 100 篇，更新旧文章时刷新其顺序', async () => {
  const mark = readingMark(['第一句'], 0);
  for (let i = 0; i < 100; i++) await saveProgress({ key: String(i), mark });
  await saveProgress({ key: '0', mark });
  await saveProgress({ key: '100', mark });
  expect(await readProgress('0')).toEqual(mark);
  expect(await readProgress('1')).toBeUndefined();
  expect(await readProgress('100')).toEqual(mark);
});

it('升级已加密的旧配置，按同名音色迁移，不改动密钥或授权',async()=>{
  await saveSettings({voiceId:'multi_male_m191_v3_uranus_bigtts',apiKey:'example',customResourceId:'seed-tts-3.0'});
  await migrateSettings();
  expect(store.voiceId).toBe('zh_male_m191_uranus_bigtts');
  expect(await loadSettings()).toMatchObject({apiKey:'example',customResourceId:'seed-tts-2.0',cloudAllowed:false});
});

it('升级保留复刻音色、密钥、阅读进度、档案和偏好，不重复改写已有密文', async () => {
  const settings = {
    apiKey: 'offline', rate: 1.5, rememberProgress: false, voiceId: 'custom',
    customResourceId: 'seed-icl-1.0', customSpeaker: 'S_test',
  };
  await saveSettings(settings);
  await saveProgress({ key: 'page', mark: readingMark(['正文'], 0) });
  store.novelShelf = await seal('novelShelf', [{ name: '书' }]);
  const before = structuredClone(store);
  await migrateSettings();
  expect(await loadSettings()).toMatchObject(settings);
  expect(store).toEqual(before);
  await clearProgress();
  expect(store.novelShelf).toEqual(before.novelShelf);
  expect(await loadSettings()).toMatchObject(settings);
});

it('手填已移除的音色时同样换成表内音色，重新加载后不再迁移', async () => {
  await saveSettings({
    voiceId: 'custom', customResourceId: 'doubao-seed-tts-3.0',
    customSpeaker: 'multi_male_qingcang_v3_uranus_bigtts',
  });
  await migrateSettings();
  expect(await loadSettings()).toMatchObject({
    voiceId: 'zh_male_ruyayichen_uranus_bigtts',
    customSpeaker: 'zh_male_ruyayichen_uranus_bigtts', customResourceId: 'seed-tts-2.0',
  });
  const before = structuredClone(store);
  await migrateSettings();
  expect(store).toEqual(before);
});
