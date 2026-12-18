import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Reply, ToOffscreen } from '../lib/messages.ts';
import { DEFAULT_SETTINGS, type Settings } from '../lib/settings.ts';

type Listener = (message: ToOffscreen, sender: object, respond: (reply: Reply) => void) => void;
let receive: Listener;
const synthesize = vi.hoisted(() => vi.fn<typeof import('../lib/tts/volc.ts').synthesize>());
vi.mock('wxt/browser', () => ({
  browser: { runtime: { onMessage: { addListener(fn: Listener) { receive = fn; } } } },
}));
vi.mock('../lib/tts/volc.ts', () => ({ synthesize }));

beforeAll(async () => {
  vi.stubGlobal('Audio', class extends EventTarget {
    pause() {}
    async play() {}
  });
  await import('../entrypoints/offscreen/main.ts');
});
afterAll(() => vi.unstubAllGlobals());

function preview(settings: Partial<Settings>, text: string): Promise<Reply> {
  return new Promise((resolve) => {
    receive({ to: 'offscreen', type: 'preview', config: { ...DEFAULT_SETTINGS, cloudAllowed: true, ...settings }, text }, {}, resolve);
  });
}

it('即使设置还没同步，更换 API Key 后也要重新鉴权，失败后可以重试', async () => {
  synthesize.mockResolvedValueOnce(new Blob()).mockRejectedValueOnce(new Error('鉴权失败')).mockResolvedValueOnce(new Blob());
  const text = '测试换密钥';
  expect(await preview({ apiKey: 'key-a' }, text)).toEqual({ ok: true });
  expect(await preview({ apiKey: 'key-a', rate: 2 }, text)).toEqual({ ok: true });
  expect(synthesize).toHaveBeenCalledTimes(1);
  expect(await preview({ apiKey: 'key-b' }, text)).toEqual({ ok: false, error: '鉴权失败' });
  expect(synthesize.mock.calls[1]![1].auth).toEqual({ apiKey: 'key-b' });
  expect(await preview({ apiKey: 'key-b' }, text)).toEqual({ ok: true });
});

it('鉴权模式、AppID 或 Access Token 变化时不复用上一个凭证的音频', async () => {
  synthesize.mockReset().mockResolvedValue(new Blob());
  const text = '测试旧版凭证';
  const legacy = { authMode: 'appToken', appId: 'app-1', accessToken: 'token-1' } as const;
  await preview({ apiKey: 'key-a' }, text);
  await preview(legacy, text);
  await preview({ ...legacy, appId: 'app-2' }, text);
  await preview({ ...legacy, appId: 'app-2', accessToken: 'token-2' }, text);
  expect(synthesize.mock.calls.map(([, options]) => options.auth)).toEqual([
    { apiKey: 'key-a' },
    { appId: 'app-1', accessToken: 'token-1' },
    { appId: 'app-2', accessToken: 'token-1' },
    { appId: 'app-2', accessToken: 'token-2' },
  ]);
});

it('60 条缓存按最近使用顺序淘汰，同一句换音色会重新合成', async () => {
  synthesize.mockReset().mockResolvedValue(new Blob());
  const settings = { apiKey: 'cache-test' };
  for (let i = 0; i < 60; i++) await preview(settings, String(i));
  await preview(settings, '0');
  await preview(settings, '60');
  await preview(settings, '0');
  expect(synthesize).toHaveBeenCalledTimes(61);
  await preview(settings, '1');
  expect(synthesize).toHaveBeenCalledTimes(62);
  await preview({ ...settings, voiceId: 'custom', customSpeaker: 'new-voice' }, '0');
  expect(synthesize).toHaveBeenCalledTimes(63);
  expect(synthesize.mock.lastCall?.[1].speaker).toBe('new-voice');
});
