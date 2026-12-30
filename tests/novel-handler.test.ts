import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import { novelRequest, permissionsRemoved } from '../lib/novel/handler.ts';
import { newBook } from '../lib/novel/core.ts';
import { parseAliases, roleEdit, type ArchiveEdit } from '../lib/novel/edits.ts';
import { ALL_VOICES, XIAOHE_V2 } from '../lib/voices.ts';
import { account, bindBook, books, updateBook, saveAccount } from '../lib/novel/store.ts';
import { recordPlot } from '../lib/novel/plot.ts';
import { identity, novelTitle } from '../lib/novel/identity.ts';

const { data, contains, send, contexts } = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  contains: vi.fn(),
  send: vi.fn(),
  contexts: vi.fn(),
}));
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: { getURL: (path: string) => path, sendMessage: send, getContexts: contexts },
    permissions: { contains, remove: vi.fn().mockResolvedValue(true) },
    storage: {
      local: {
        get: async (k: string | string[]) => Object.fromEntries([k].flat().map(key => [key, data.get(key)])),
        set: async (obj: Record<string, unknown>) => Object.entries(obj).forEach(([k, v]) => data.set(k, v)),
        remove: async (k: string) => data.delete(k),
      },
    },
  },
}));
const key = crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
vi.mock('../lib/local-key.ts', () => ({ localKey: () => key }));

const cfg = { provider: 'openai' as const, allowed: true, key: 'local-only', model: 'example' };
const player = { url: '/offscreen.html' };
const request = () =>
  novelRequest(
    {
      action: 'analyze',
      id: 'run',
      batch: { before: '', after: '', people: [], pieces: [{ id: '0.0', text: '晨雾' }] },
    },
    player,
  );
const fetcher = vi.fn();
beforeEach(async () => {
  data.clear();
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
  contains.mockResolvedValue(true);
  send.mockResolvedValue({});
  contexts.mockResolvedValue([]);
  await novelRequest({ action: 'save', account: cfg, clear: false }, { url: '/options.html' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('清除密钥后不恢复过期表单，另一服务的加密设置保留', async () => {
  await saveAccount({ ...cfg, provider: 'deepseek', key: 'second-key' });
  expect(JSON.stringify([...data])).not.toMatch(/local-only|second-key/);
  await saveAccount(cfg, true);
  expect((await account('openai')).allowed).toBe(false);
  expect((await account()).key).toBe('second-key');
  await expect(saveAccount({ ...cfg, key: '' })).rejects.toThrow();
});
it('删除书籍后拒绝延迟写入与旧版本覆盖', async () => {
  const book = await updateBook(newBook('测试小说', ['1'], 'voice'), 'create');
  const old = structuredClone(book);
  await updateBook(book, 'update');
  await expect(updateBook(old, 'update')).rejects.toThrow();
  await updateBook(book, 'delete');
  await expect(updateBook(book, 'update')).rejects.toThrow();
  expect(await books()).toEqual([]);
});

const editBook = (id: string, edit: ArchiveEdit) =>
  novelRequest({ action: 'archive', id, edit }, { url: '/options.html#books' });

const identify = (path: string, title?: string, host = 'read.test') =>
  novelRequest({ action: 'identify', title }, { url: 'https://' + host + path });

const options = { url: '/options.html#books' };
const chooseDefault = (id: string | null, previous: string | null = null) =>
  novelRequest({ action: 'defaultBook', id, previous }, options);
const shelf = () => novelRequest({ action: 'lookup', list: true, keys: [] }, options);

it('默认文档按编号加密保存，改名不丢，切换、取消和删除不影响其他书的开关', async () => {
  const a = await updateBook(newBook('特种兵在都市', [], XIAOHE_V2), 'create');
  const keys = (await identify('/book/2/1', '三体')).keys!;
  const b = newBook('三体', [], XIAOHE_V2);
  await bindBook(keys, undefined, b.id, false, b);
  expect((await shelf()).defaultId).toBeNull();
  const denied = await novelRequest({ action: 'defaultBook', id: a.id, previous: null }, { url: 'https://read.test' });
  expect(denied.error).toBeTruthy();
  expect(await chooseDefault(a.id)).toEqual({ defaultId: a.id });
  const lookup = { action: 'lookup' as const, list: true, keys: [] };
  const tab = { incognito: false } as Browser.tabs.Tab;
  expect(await novelRequest(lookup, { tab })).toEqual({
    choices: [{ id: a.id, name: a.name }, { id: b.id, name: b.name }], defaultId: a.id,
  });
  expect(await novelRequest(lookup, { tab: { ...tab, incognito: true } })).toEqual({});
  await editBook(a.id, { type: 'rename', before: a.name, name: '新名字' });
  expect((await shelf()).defaultId).toBe(a.id);
  expect(JSON.stringify([...data])).not.toContain(a.id);
  expect((await identify('/book/2/2', '三体')).book).toMatchObject({ id: b.id, enabled: false });
  expect((await chooseDefault(b.id, a.id)).defaultId).toBe(b.id);
  expect((await chooseDefault(null, b.id)).defaultId).toBeNull();
  await chooseDefault(a.id);
  await updateBook(a, 'delete');
  expect((await shelf()).defaultId).toBeNull();
  expect(data.get('novelDefaultBook')).toBeNull();
  expect((await chooseDefault(a.id)).error).toMatch(/已删除/);
  expect((await identify('/book/2/3')).book).toMatchObject({ id: b.id, enabled: false });
});

it('并发设置只接受首个选择，自动关联前再次检查默认设置和书号冲突', async () => {
  const a = newBook('特种兵在都市', [], XIAOHE_V2);
  await bindBook((await identify('/book/1/1', a.name)).keys!, undefined, a.id, true, a);
  const b = await updateBook(newBook('三体', [], XIAOHE_V2), 'create');
  const [accepted, stale] = await Promise.all([chooseDefault(a.id), chooseDefault(b.id)]);
  expect(accepted.defaultId).toBe(a.id);
  expect(stale.error).toMatch(/已变化/);
  const conflict = await identify('/book/2/1', a.name);
  expect(conflict.conflict).toBe(true);
  await expect(bindBook(conflict.keys!, undefined, a.id, true, undefined, a.id)).rejects.toThrow('已变化');
  const page = (await identify('/unknown')).keys!;
  await chooseDefault(b.id, a.id);
  await expect(bindBook(page, undefined, a.id, true, undefined, a.id)).rejects.toThrow('已变化');
  expect((await identify('/unknown')).book).toBeUndefined();
  await bindBook(page, undefined, b.id, true, undefined, b.id);
  await bindBook(page, b.id, a.id, true);
  expect((await identify('/unknown')).book?.id).toBe(a.id);
  expect((await shelf()).defaultId).toBe(b.id);
});

it('同域名按网页书名认书，改档名不会改变归属，换档不覆盖纠正且旧章不回跳', async () => {
  const first = await identify('/a', '夜航');
  const a = newBook('自定义档名', [], XIAOHE_V2);
  a.fixes.line = '林雪';
  await bindBook(first.keys!, undefined, a.id, true, a);
  const next = await identify('/b', '夜航');
  expect(next.book?.id).toBe(a.id);
  expect((await identify('/b', '另一部')).book).toBeUndefined();
  expect((await identify('/a', '夜航', 'other.test')).book).toBeUndefined();
  expect((await identify('/a')).book).toBeUndefined();
  await editBook(a.id, { type: 'rename', before: a.name, name: '改名' });
  const b = newBook('改名', [], XIAOHE_V2);
  await bindBook(next.keys!, a.id, b.id, true, b);
  expect((await identify('/a', '夜航')).book).toMatchObject({ id: b.id, fixes: {} });
  await expect(bindBook(first.keys!, a.id, a.id, true)).rejects.toThrow('已变化');
  await expect(bindBook(first.keys!, b.id, 'deleted', true)).rejects.toThrow('已删除');
  await expect(updateBook(next.book!, 'update', next.book!)).rejects.toThrow('已变化');
  expect((await identify('/c', '夜航')).book?.id).toBe(b.id);
  await bindBook(first.keys!, b.id, a.id, true);
  expect((await identify('/b', '夜航')).book).toMatchObject({ id: a.id, fixes: a.fixes, name: '改名' });
});

it('旧书号命中时迁移关闭状态，旧单页记录不能抢回默认选择，书号冲突必须手选', async () => {
  const keys = await identity('https://read.test/book/12/1');
  const legacy = newBook('旧档', keys, XIAOHE_V2);
  legacy.enabled = false;
  await updateBook(legacy, 'create');
  const next = await identify('/book/12/2', '夜航');
  expect(next.book).toMatchObject({ enabled: false, id: legacy.id });
  expect((await identify('/other', '夜航')).book?.enabled).toBe(false);
  const b = newBook('新档', [], XIAOHE_V2);
  await bindBook(next.keys!, legacy.id, b.id, true, b);
  expect((await identify('/book/12/1')).book?.id).toBe(b.id);
  const other = await identify('/book/13/1', '夜航');
  expect(other.conflict).toBe(true);
  expect(other.book).toBeUndefined();
  await bindBook(other.keys!, undefined, b.id, true);
  await bindBook(next.keys!, b.id, b.id, false);
  expect((await identify('/book/12/3', '夜航')).book?.enabled).toBe(false);
  expect((await identify('/book/13/2', '夜航')).book?.enabled).toBe(true);
  expect((await identify('/unknown', '夜航')).book).toBeUndefined();
  expect((await identify('/book/12/2', '另一本')).book).toBeUndefined();
});

it('无痕窗口不能保存关联，并发换档只有首个有效选择写入', async () => {
  const { keys } = await identify('/a', '同舟');
  const a = newBook('初始存档', [], XIAOHE_V2);
  const result = await novelRequest(
    { action: 'bind', keys: keys!, target: a.id, create: a, enabled: true },
    { tab: { incognito: true } as Browser.tabs.Tab },
  );
  expect(result.error).toBeTruthy();
  expect(await books()).toHaveLength(0);
  await bindBook(keys!, undefined, a.id, true, a);
  const b = newBook('第一份', [], XIAOHE_V2);
  const c = newBook('第二份', [], XIAOHE_V2);
  const updates = await Promise.allSettled([b, c].map((target) => bindBook(keys!, a.id, target.id, true, target)));
  expect(updates.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect((await identify('/b', '同舟')).book?.id).toBe(b.id);
  expect((await books()).map((book) => book.id)).toEqual([a.id, b.id]);
  expect(JSON.stringify([...data])).not.toMatch(/同舟|read.test|第一份/);
});

it('提取明确的书名，忽略章名、站名和普通网页标题', () => {
  expect(novelTitle(' 《夜航》 ', '资讯')).toBe('夜航');
  expect(novelTitle(undefined, '夜航_第一百章 归途_阅读网')).toBe('夜航');
  expect(novelTitle(undefined, '夜航 第101章 起风 - 阅读网')).toBe('夜航');
  expect(novelTitle(undefined, '第12章 雨夜 - 夜航 - 阅读网')).toBe('夜航');
  expect(novelTitle(undefined, '第12章 雨夜-夜航-阅读网')).toBe('夜航');
  expect(novelTitle(undefined, '《夜航》 - 阅读网', '第 2 章 风雨')).toBe('夜航');
  expect(novelTitle(undefined, '第12章 雨夜 - 阅读网')).toBeUndefined();
  expect(novelTitle(undefined, '《夜航》书评 - 阅读网')).toBeUndefined();
});

it('剧情加密保存，跨窗口合并改名，清空后拒绝过期分析复写并保留配音', async () => {
  const source = newBook('海港', ['p'], XIAOHE_V2);
  source.roles.push({ name: '林雪', aliases: ['夜莺'], voice: XIAOHE_V2, roleId: 'r3', source: '手动' });
  const saved = await updateBook(source, 'create');
  const local = structuredClone(saved);
  const chapter = { first: 0, page: 'p', number: 1 };
  recordPlot(local, chapter, { kind: '摘要', text: '林雪已越过断桥', evidence: '0.0' }, 'sig');
  await editBook(saved.id, { type: 'rename', before: '海港', name: '雾港' });
  const synced = await updateBook(local, 'update', saved);
  expect(synced.name).toBe('雾港');
  expect(JSON.stringify([...data])).not.toMatch(/断桥|夜莺/);
  expect((await books())[0]?.plot?.chapters[0]?.notes[0]?.text).toBe('林雪已越过断桥');
  const delayed = structuredClone(synced);
  recordPlot(delayed, chapter, { kind: '事件', text: '大桥被人炸毁', evidence: '1.0' }, 'sig2');
  expect((await editBook(saved.id, { type: 'plot', operation: 'clear', revision: 0 })).error).toContain('已变化');
  const result = await editBook(saved.id, { type: 'plot', operation: 'clear', revision: 1 });
  expect(result.book?.plot?.chapters).toEqual([]);
  await expect(updateBook(delayed, 'update', synced)).rejects.toThrow('已变化');
  const [fresh] = await books();
  expect(fresh?.roles).toEqual(saved.roles);
  expect(fresh?.plot?.chapters).toEqual([]);
});

it('关闭的旧档案可独立改名、维护别名和分配声音，保留编号、章节、纠正和关系', async () => {
  const old = newBook('雾港来信 第十二章', ['ch12', 'ch13'], XIAOHE_V2);
  old.enabled = false;
  old.roles.push({ name: '林舟', aliases: ['小舟'], voice: '' });
  old.relations = [{ from: 'r3', to: 'r1', title: '师父', mark: 'chapter' }];
  old.fixes.c = '林舟';
  delete old.schemaVersion;
  await updateBook(old, 'create');
  const other = newBook('雾港来信', ['other'], XIAOHE_V2);
  other.roles.push({ name: '林舟', aliases: [], voice: XIAOHE_V2, roleId: 'r3', source: '手动' });
  await updateBook(other, 'create');
  const rename = (name: string) => editBook(old.id, { type: 'rename', before: old.name, name });
  expect((await rename('  ')).error).toContain('80');
  expect((await rename('长'.repeat(81))).error).toContain('80');
  const { book } = await rename('  雾港来信  ');
  expect(book?.roles[3]?.roleId).toBe('r3');
  expect((await rename('过期名称')).error).toContain('已变化');
  const aliases = parseAliases(' 舟哥、阿舟, 舟哥 ， ');
  expect(aliases).toEqual(['舟哥', '阿舟']);
  const changed = await editBook(old.id, roleEdit(book!.roles[3], '', '', aliases));
  expect(changed.book?.roles[3]).toMatchObject({ voice: '', aliases, blockedAliases: ['小舟'] });
  const voice = ALL_VOICES[6]!.id;
  await editBook(old.id, roleEdit(book!.roles[3], '', voice, ['小舟']));
  const [saved, untouched] = await books();
  expect(saved).toMatchObject({
    id: old.id, enabled: false, name: other.name, keys: old.keys, relations: old.relations, fixes: old.fixes,
  });
  expect(saved?.roles[3]).toMatchObject({ roleId: 'r3', voice, aliases, blockedAliases: ['小舟'], source: '手动' });
  expect(untouched).toEqual(other);
  expect(JSON.stringify([...data])).not.toMatch(/林舟|雾港|阿舟/);
  expect(fetcher).not.toHaveBeenCalled();
});

it('旧表单换声保留自动新增人物和别名，冲突、重名和删除后的修改不能写回', async () => {
  const book = newBook('雨夜', ['rain'], XIAOHE_V2);
  book.roles.push({ name: '林雪', aliases: [], voice: XIAOHE_V2, source: '自动', roleId: 'r3' });
  await updateBook(book, 'create');
  const later = structuredClone(book);
  later.roles[3]!.aliases.push('小雪');
  later.roles.push({ name: '林舟', aliases: ['小舟'], voice: '', roleId: 'r4', source: '自动' });
  await updateBook(later, 'update', book);
  const voice = ALL_VOICES[5]!.id;
  const stale = book.roles[3]!;
  const save = (edit: ArchiveEdit) => editBook(book.id, edit);
  const result = await save(roleEdit(stale, '', voice, []));
  expect(result.book?.roles.slice(3)).toMatchObject([{ name: '林雪', aliases: ['小雪'], voice }, later.roles[4]!]);
  expect((await save(roleEdit(stale, '', ALL_VOICES[7]!.id, []))).error).toContain('已变化');
  expect((await save(roleEdit(stale, '', XIAOHE_V2, ['雪儿']))).error).toContain('已变化');
  expect((await save(roleEdit(undefined, '小舟', voice, []))).error).toContain('已被');
  expect((await save(roleEdit(undefined, '林舟', voice, []))).error).toContain('已被');
  expect((await save(roleEdit(undefined, '沈月', voice, ['小雪']))).error).toContain('已被');
  expect((await save(roleEdit(book.roles[0], '', voice, ['说书人']))).error).toContain('不支持别名');
  expect((await save(roleEdit(book.roles[0], '', 'invalid', []))).error).toContain('音色');
  expect((await books())[0]).toEqual(result.book);
  await updateBook(book, 'delete');
  expect((await save(roleEdit(undefined, '沈月', voice, []))).error).toContain('已删除');
  expect(await books()).toEqual([]);
});

it('只有设置页能按编号提交，播放器明确没有对应会话时才回退到本地档案', async () => {
  const book = await updateBook(newBook('夜航', ['night'], XIAOHE_V2), 'create');
  const edit = { type: 'rename' as const, before: book.name, name: '夜航记' };
  const request = { action: 'archive' as const, id: book.id, edit };
  expect((await novelRequest(request, { url: 'https://example.org/book/1' })).error).toBeTruthy();
  contexts.mockResolvedValue([{}]);
  send.mockRejectedValueOnce(Error('连接已断开'));
  expect((await editBook(book.id, edit)).error).toContain('连接已断开');
  send.mockResolvedValueOnce({ error: '当前档案已变化' });
  expect((await editBook(book.id, edit)).error).toContain('已变化');
  expect(send).toHaveBeenLastCalledWith({ to: 'offscreen', type: 'archive', id: book.id, edit });
  expect((await books())[0]).toEqual(book);
  send.mockResolvedValueOnce({ inactive: true });
  expect((await editBook(book.id, edit)).book?.name).toBe('夜航记');
});
it('无权限不调用，鉴权失败后停止重试，换配置才重试', async () => {
  contains.mockResolvedValueOnce(false);
  expect((await request()).error).toContain('授权');
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValue(new Response('', { status: 401 }));
  expect((await request()).error).toContain('密钥');
  await request();
  expect(fetcher).toHaveBeenCalledOnce();
});
it('限流冷却后恢复请求', async () => {
  vi.useFakeTimers();
  fetcher.mockResolvedValue(new Response('', { status: 429 }));
  await request();
  await request();
  expect(fetcher).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(31000);
  await request();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it.each(['超时', '撤权', '取消'])('%s 中止进行中的分析', async (reason) => {
  vi.useFakeTimers();
  let start!: () => void;
  const ready = new Promise<void>((resolve) => {
    start = resolve;
  });
  fetcher.mockImplementation(
    (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        start();
      }),
  );
  const res = request();
  await ready;
  vi.advanceTimersByTime(29_999);
  expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(false);
  if (reason === '超时') vi.advanceTimersByTime(1);
  else if (reason === '撤权') await permissionsRemoved(['https://api.openai.com/*']);
  else await novelRequest({ action: 'cancel', id: 'run' }, player);
  expect((await res).error).toBe(reason === '超时' ? '分析超时' : '分析已取消');
  expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(true);
});

it('读取旧书时保留别名、手动标记和重复配音，避免挤占已绑定音色', async () => {
  const b = newBook('春雨', ['key'], 'zh_female_tianmeitaozi_uranus_bigtts');
  b.roles[1]!.voice = 'multi_male_m191_v3_uranus_bigtts';
  b.roles[2]!.voice = 'zh_female_cancan_uranus_bigtts';
  b.roles.push({ name: '雪', aliases: ['小雪'], voice: b.roles[2]!.voice });
  b.roles.push({ name: '林', aliases: [], voice: 'multi_female_xiaohe_taiwan_v3_uranus_bigtts' });
  b.fixes.key = '雪';
  await updateBook(b, 'create');
  const [result] = await books();
  expect(result!.roles[1]!.voice).toBe('zh_male_m191_uranus_bigtts');
  expect(new Set(result!.roles.map((r) => r.voice)).size).toBe(4);
  expect(result!.schemaVersion).toBe(2);
  expect(result!.version).toBe(b.version);
  expect(result!.roles[3]).toEqual({
    roleId: 'r3',
    source: '已有',
    name: '雪',
    aliases: ['小雪'],
    voice: result!.roles[2]!.voice,
  });
  expect(result!.fixes).toEqual(b.fixes);
  expect((await books())[0]).toEqual(result);
});

it('并发纠正按片段合并，保留仅新增的关系，冲突和删除后写入均被拒绝', async () => {
  const first = await updateBook(newBook('渡口', ['book'], 'voice'), 'create');
  const left = structuredClone(first),
    right = structuredClone(first);
  left.fixes.a = '旁白';
  left.relations = [{ from: 'r1', to: 'r2', title: '姐姐', mark: 'm' }];
  right.fixes.b = '配角女声';
  await Promise.all([updateBook(left, 'update', first), updateBook(right, 'update', first)]);
  const [saved] = await books();
  expect(saved?.fixes).toEqual({ a: '旁白', b: '配角女声' });
  expect(saved?.relations).toEqual(left.relations);
  const conflict = structuredClone(first);
  conflict.fixes.a = '配角男声';
  await expect(updateBook(conflict, 'update', first)).rejects.toThrow('档案已变化');
  await updateBook(saved!, 'delete');
  await expect(updateBook(right, 'update', first)).rejects.toThrow();
});
