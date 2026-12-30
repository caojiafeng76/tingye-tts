import { afterEach, expect, it, vi } from 'vitest';
import { synthesize } from '../lib/tts/volc.ts';
import { ALL_VOICES, XIAOHE_V2, TTS2_RESOURCE, DEFAULT_VOICE_ID, upgradeVoice } from '../lib/voices.ts';
import { newBook, upgradeBook, voices, delivery, tones } from '../lib/novel/core.ts';

const opts = { auth: { apiKey: 'offline' }, speaker: XIAOHE_V2, resourceId: TTS2_RESOURCE };
const audio = '{"code":0,"data":"YQ=="}{"code":20000000}';
afterEach(() => { vi.unstubAllGlobals(); });

it.each(tones)('2.0 旁白和对白指令与正文分开传递：%s', async (tone) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(audio));
  vi.stubGlobal('fetch', fetch);
  for (const narration of [true, false]) {
    const instruction = delivery(tone, narration);
    const blob = await synthesize('早安', { ...opts, tone: instruction });
    expect(await blob.text()).toBe('a');
    const [url, init] = fetch.mock.lastCall!;
    expect(url).toBe('https://openspeech.bytedance.com/api/v3/tts/unidirectional');
    expect(init?.headers).toMatchObject({ 'X-Api-Key': 'offline', 'X-Api-Resource-Id': 'seed-tts-2.0' });
    const params = JSON.parse(String(init?.body)).req_params;
    expect(params).toMatchObject({ text: '早安', speaker: XIAOHE_V2, audio_params: { format: 'mp3' } });
    if (tone === '自然') expect(params.additions).toBeUndefined();
    else expect(JSON.parse(params.additions)).toEqual({
      context_texts: [narration ? instruction + '。' : '请用' + tone + '的语气朗读。'],
    });
  }
});

it('旧资源或旧音色不得通过自定义配置发送请求', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const patch of [
    { resourceId: 'seed-tts-3.0' }, { resourceId: 'doubao-seed-tts-3.0' },
    { speaker: 'multi_male_m191_v3_uranus_bigtts' },
  ]) await expect(synthesize('测试', { ...opts, ...patch })).rejects.toThrow('已移除');
  expect(fetch).not.toHaveBeenCalled();
});

it('旧版清单和顺序固定，英文声音只供手选', () => {
  const list = ALL_VOICES.filter((v) => v.resourceId === TTS2_RESOURCE);
  expect(list.map((v) => v.name.replace(' 2.0', ''))).toEqual([
    '甜美桃子','小何','Vivi','知性灿灿','爽快思思','邻家女孩','甜美小源','清新女声','流畅女声','魅力女友',
    '撒娇学妹','儿童绘本','云舟','小天','刘飞','少年梓辛','儒雅逸辰','Tim (英文)','Dacey (英文)',
  ]);
  expect(DEFAULT_VOICE_ID).toBe(XIAOHE_V2);
  expect(new Set(list.map((v) => v.id)).size).toBe(19);
  expect(voices('男')).toHaveLength(5);
  expect(voices('女')).toHaveLength(12);
  for (const v of list) {
    const roles = newBook('桥', [], v.id).roles;
    expect(new Set(roles.map((r) => r.voice)).size).toBe(3);
    expect(roles.slice(1).every((r) => r.voice.startsWith('zh_'))).toBe(true);
  }
});

it('原有 18 个选择全部落入旧版 2.0 清单，二次迁移不变', () => {
  const names = {
    female: 'xiaohe_taiwan tuanzi xiaoxue shaoergushi zhixingnv wenrouxiaoya wenroushunv liuchangnv qiaopinv',
    male: 'm191 taocheng xuanyijieshuo shenyeboke qingcang youyoujunzi yangguangqingnian ruyayichen kailangdidi',
  };
  for (const [gender, keys] of Object.entries(names)) {
    for (const key of keys.split(' ')) {
      const id = upgradeVoice('multi_' + gender + '_' + key + '_v3_uranus_bigtts');
      expect(id.startsWith('zh_' + gender + '_')).toBe(true);
      expect(ALL_VOICES.find((v) => v.id === id)?.resourceId).toBe(TTS2_RESOURCE);
      expect(upgradeVoice(id)).toBe(id);
    }
  }
});

it('同名和锁定优先，重复配音、建议音色和别名同步迁移', () => {
  const book = newBook('桥', [], XIAOHE_V2);
  const a = 'multi_male_qingcang_v3_uranus_bigtts';
  const b = 'multi_male_youyoujunzi_v3_uranus_bigtts';
  book.roles.push(
    { name: '甲', aliases: [], voice: a, source: '自动' },
    { name: '乙', aliases: ['小乙'], voice: b, source: '手动', suggestion: { voice: a, reason: '年长' } },
    { name: '丙', aliases: [], voice: b, source: '自动' },
    { name: '丁', aliases: [], voice: 'multi_male_taocheng_v3_uranus_bigtts' },
  );
  upgradeBook(book);
  const [, , , first, locked, shared, last] = book.roles;
  expect(locked).toMatchObject({ voice: 'zh_male_ruyayichen_uranus_bigtts', source: '手动', aliases: ['小乙'] });
  expect(shared?.voice).toBe(locked?.voice);
  expect(last?.voice).toBe('zh_male_taocheng_uranus_bigtts');
  expect(first?.voice).not.toBe(locked?.voice);
  expect(JSON.stringify(book)).not.toContain('_v3_');
  const snapshot = structuredClone(book);
  expect(upgradeBook(book)).toEqual(snapshot);
});

it.each([
  ['speaker permission denied', '音色未授权'],
  ['resource mismatch', '资源 ID 与音色不匹配'],
  ['invalid auth', '鉴权失败'],
])('403 区分音色和鉴权错误，不回显正文 %s', async (reason, hint) => {
  vi.stubGlobal('fetch', async () => Response.json({ message: reason + ' 敏感正文' }, { status: 403 }));
  const result = await synthesize('测试', opts).catch((e) => e);
  expect(result.message).toContain(hint);
  expect(result.message).not.toContain('敏感正文');
});

it.each([
  ['seed-tts-2.0', XIAOHE_V2, true],
  ['seed-icl-1.0', 'S_custom', false],
  ['seed-tts-1.0', 'zh_female_cancan_mars_bigtts', false],
])('旧版凭证和语气指令按资源处理 %s', async (resourceId, speaker, instructions) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(audio));
  vi.stubGlobal('fetch', fetch);
  await synthesize('你好', { auth: { appId: 'a', accessToken: 'b' }, tone: '轻声', resourceId, speaker });
  const [, init] = fetch.mock.calls[0]!;
  expect(init?.headers).toMatchObject({
    'X-Api-App-Id': 'a', 'X-Api-Access-Key': 'b', 'X-Api-Resource-Id': resourceId,
  });
  const params = JSON.parse(String(init?.body)).req_params;
  expect(params.speaker).toBe(speaker);
  expect(!!params.additions).toBe(instructions);
});
