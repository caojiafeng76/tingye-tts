import { afterEach, expect, it, vi } from 'vitest';
import { synthesize } from '../lib/tts/volc.ts';

const options = { auth: { apiKey: 'test' }, speaker: 'test', resourceId: 'test' };
const encode = (s: string) => new TextEncoder().encode(s);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('HTTP 分片跨越 JSON 边界时先交付首块，收到结束标记就返回完整 MP3', async () => {
  const cancel = vi.fn();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream({ start(c) { stream = c; }, cancel }));
  vi.stubGlobal('fetch', async () => response);
  const parts: number[][] = [];
  const result = synthesize('测试', { ...options, onAudio: (bytes) => parts.push([...bytes]) });
  stream.enqueue(encode('{"code":0,"data":"AQ'));
  stream.enqueue(encode('I="}{"code":0,'));
  await vi.waitFor(() => expect(parts).toEqual([[1, 2]]));
  stream.enqueue(encode('"data":"Aw=="}{"code":20000000}'));
  const blob = await result;
  expect(parts).toEqual([[1, 2], [3]]);
  expect(blob.type).toBe('audio/mpeg');
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body!.locked).toBe(false);
});

it('将取消信号传给 fetch，流中途返回错误时不交付残缺音频作为结果', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(encode('{"code":0,"data":"AQ=="}{"code":55000000,"message":"error"}'));
    },
    cancel,
  })));
  vi.stubGlobal('fetch', fetch);
  await expect(synthesize('测试', { ...options, signal: controller.signal })).rejects.toThrow('火山服务端错误');
  controller.abort();
  expect(fetch.mock.calls[0]![1].signal?.aborted).toBe(true);
  expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  expect(cancel).toHaveBeenCalledOnce();
});

it('最后一块 JSON 被截断时拒绝残缺音频', async () => {
  vi.stubGlobal('fetch', async () => new Response('{"code":0,"data":"AQ=="}{"code":0,"data":"Aw'));
  await expect(synthesize('测试', options)).rejects.toThrow('不完整');
});

it('等待响应头超时后中止网络请求并返回可重试的提示', async () => {
  vi.useFakeTimers();
  let signal!: AbortSignal;
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    signal = init.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const result = expect(synthesize('测试', options)).rejects.toThrow('超时');
  await vi.advanceTimersByTimeAsync(30_001);
  expect(signal.aborted).toBe(true);
  await result;
  expect(vi.getTimerCount()).toBe(0);
});

it('每次收到数据都重置等待时间，流停滞时取消读取', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ start(c) { source = c; }, cancel })));
  const result = expect(synthesize('测试', options)).rejects.toThrow('超时');
  await vi.advanceTimersByTimeAsync(20_000);
  source.enqueue(encode('{"code":0,"data":"AQ=="}'));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(cancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10_001);
  expect(cancel).toHaveBeenCalledOnce();
  await result;
});

it('主动取消保留调用方的原因，不误报超时', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const signal = controller.signal;
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
    start(c) { c.enqueue(encode('{"code":0,"data":"AQ=="}')); },
    cancel,
  })));
  const reason = new Error('切换句子');
  const promise = synthesize('测试', { ...options, signal, onAudio: () => controller.abort(reason) });
  await expect(promise).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledOnce();
});
