import { browser } from 'wxt/browser';
import { seal, unseal } from '../protected-data.ts';
import { services, type Provider, type Account } from './api.ts';
import { type Book, upgradeBook } from './core.ts';
import { applyEdit, type ArchiveEdit } from './edits.ts';
import { bindingFor, type Binding } from './identity.ts';

const shelf = 'novelShelf';
const defaultKey = 'novelDefaultBook';
const selected = 'novelProvider';
const keyOf = (provider: Provider) => 'novelKey_' + provider;
export async function account(provider?: Provider): Promise<Account> {
  const active = provider ?? (await browser.storage.local.get(selected))[selected];
  const id: Provider = active === 'deepseek' ? 'deepseek' : 'openai';
  const key = keyOf(id);
  const data = (await browser.storage.local.get(key))[key];
  return data
    ? unseal<Account>(key, data as Awaited<ReturnType<typeof seal>>)
    : { provider: id, model: services[id].model, key: '', allowed: false };
}
export async function saveAccount(a: Account, clear = false) {
  if (a.provider !== 'openai' && a.provider !== 'deepseek') throw Error('未知服务');
  const field = keyOf(a.provider);
  if (clear) return browser.storage.local.remove(field);
  const key = a.key.trim() || (await account(a.provider)).key;
  if (!key || !a.model.trim()) throw Error('请填写密钥和模型');
  await browser.storage.local.set({
    [selected]: a.provider,
    [field]: await seal(field, { ...a, key, model: a.model.trim() }),
  });
}

let pending = Promise.resolve();
export async function bookList() {
  await pending;
  return readShelf();
}
export async function books() {
  return (await bookList()).list;
}
async function readShelf() {
  const data = await browser.storage.local.get([shelf, defaultKey]);
  type Entry = Awaited<ReturnType<typeof seal>>;
  const list = data[shelf] ? (await unseal<Book[]>(shelf, data[shelf] as Entry)).map(upgradeBook) : [];
  const id = data[defaultKey] ? await unseal<string>(defaultKey, data[defaultKey] as Entry) : null;
  return { list, defaultId: list.some((book) => book.id === id) ? id : null };
}

// 播放器只提交相对于上次成功快照的变化。人物和关系共享编号，作为整体检查；
// 单句纠正可逐条合并。其他页面的章节关联和开关始终以书架为准。
function applyChanges(base: Book, local: Book, latest: Book): Book {
  const conflict = () => {
    throw Error('档案已变化，请重新打开朗读');
  };
  if (base.id !== latest.id || !latest.enabled || base.version > latest.version) conflict();
  if (JSON.stringify(base.bindings) !== JSON.stringify(latest.bindings)) conflict();
  if (local.name !== base.name) {
    if (latest.name !== base.name && latest.name !== local.name) conflict();
    latest.name = local.name;
  }
  // 剧情独立于角色编辑。其他窗口暂停或清空后，拒绝旧会话把先前的片段写回。
  if (local.plot?.revision !== base.plot?.revision) {
    if (latest.plot?.revision !== base.plot?.revision && JSON.stringify(latest.plot) !== JSON.stringify(local.plot))
      conflict();
    latest.plot = local.plot;
  }
  const cast = (b: Book) => JSON.stringify([b.roles, b.relations]);
  if (cast(base) !== cast(local)) {
    if (cast(latest) !== cast(base) && cast(latest) !== cast(local)) conflict();
    latest.roles = local.roles;
    latest.relations = local.relations;
  }
  for (const key of new Set([...Object.keys(base.fixes), ...Object.keys(local.fixes)])) {
    const before = base.fixes[key],
      after = local.fixes[key];
    if (before === after) continue;
    if (latest.fixes[key] !== before && latest.fixes[key] !== after) conflict();
    if (after) latest.fixes[key] = after;
    else delete latest.fixes[key];
  }
  return latest;
}

/** 读、修改、加密写回都在同一队列内，避免设置页和播放进度互相覆盖。 */
function queueWrite<T>(task: () => Promise<T>) {
  const write = pending.then(task);
  pending = write.then(
    () => {},
    () => {},
  );
  return write;
}

/** 默认选择独立于档案版本，切换默认文档不会中断正在播放的书。 */
export function setDefaultBook(id: string | null, previous: string | null) {
  return queueWrite(async () => {
    const { list, defaultId } = await readShelf();
    if (previous !== defaultId) throw Error('默认文档已变化，请重新选择');
    if (id !== null && !list.some((book) => book.id === id)) throw Error('档案已删除，请重新选择');
    await browser.storage.local.set({ [defaultKey]: id === null ? null : await seal(defaultKey, id) });
    return id;
  });
}

function writeShelf<T>(change: (list: Book[], defaultId: string | null) => T) {
  return queueWrite(async () => {
    const { list, defaultId } = await readShelf();
    const result = change(list, defaultId);
    const removed = defaultId && !list.some((book) => book.id === defaultId);
    await browser.storage.local.set({
      [shelf]: await seal(shelf, list),
      ...(removed ? { [defaultKey]: null } : {}),
    });
    return result;
  });
}

interface Match {
  book?: Book;
  binding?: Binding;
  conflict?: boolean;
}

/** 优先使用整本书的选择，最后才回退到旧版单页记录。不同书号不能仅凭同名合并。 */
function matchBook(list: Book[], keys: string[]): Match {
  if (!keys.length) return {};
  const { source, title } = bindingFor(keys);
  const all = list.flatMap((book) => (book.bindings ?? []).map((binding) => ({ book, binding })));
  const bySource = source ? all.filter((x) => x.binding.source === source) : [];
  const byTitle = title ? all.filter((x) => x.binding.title === title) : [];
  const exact = bySource.filter((x) => x.binding.title === title);
  if (exact.length === 1) return exact[0]!;
  if (bySource.length === 1 && (!title || !bySource[0]!.binding.title)) return bySource[0]!;
  if (bySource.length) return { conflict: true };
  const named = byTitle.find((x) => !x.binding.source);
  if (named && (!source || byTitle.length === 1)) return named;
  if (!source && byTitle.length === 1) return byTitle[0]!;
  const legacy = source && list.find((b) => b.keys.includes(source));
  if (legacy) return { book: legacy };
  if (byTitle.length) return { conflict: true };
  const page = all.find((x) => x.binding.page === keys[0]);
  if (page) return page;
  return { book: list.find((b) => b.keys.includes(keys[0]!)) };
}

function removeLegacyKeys(book: Book, keys: string[]) {
  if (book.keys.length) book.legacyEnabled ??= book.enabled;
  book.keys = book.keys.filter((key) => !keys.includes(key));
}

function attach(book: Book, binding: Binding, keys: string[]) {
  removeLegacyKeys(book, keys);
  (book.bindings ??= []).push(binding);
  refreshEnabled(book);
}

function refreshEnabled(book: Book) {
  book.enabled = !!book.bindings?.some((b) => b.enabled) || (!!book.keys.length && !!book.legacyEnabled);
  book.version++;
}

function view(match: Match) {
  const { book, binding, conflict } = match;
  if (!book) return { conflict };
  return { book: { ...book, enabled: binding?.enabled ?? book.legacyEnabled ?? book.enabled } };
}

/** 仅在可靠命中旧档或补全书名、编号时才写回。排队期间可能已有其他标签页换档。 */
export async function lookupBook(keys: string[], migrate = false) {
  const current = matchBook(await books(), keys);
  const hint = bindingFor(keys);
  const needsUpdate = ({ book, binding }: Match) =>
    book && (!binding || (hint.source && !binding.source) || (hint.title && !binding.title));
  if (!migrate || !needsUpdate(current)) return view(current);
  return writeShelf((list) => {
    const match = matchBook(list, keys);
    if (!match.book || !needsUpdate(match)) return view(match);
    const { book, binding } = match;
    if (binding) {
      removeLegacyKeys(book, keys);
      binding.source ??= hint.source;
      binding.title ??= hint.title;
      delete binding.page;
      refreshEnabled(book);
    } else {
      hint.enabled = book.legacyEnabled ?? book.enabled;
      attach(book, hint, keys);
      match.binding = hint;
    }
    return view(match);
  });
}

/** 用书架最新数据一次性转移当前书的关联，不复制或覆盖角色、纠正和剧情。 */
export function bindBook(keys: string[], previous: string | undefined, target: string, enabled: boolean,
  create?: Book, expectedDefault?: string | null) {
  return writeShelf((list, defaultId) => {
    const { book: old, binding, conflict } = matchBook(list, keys);
    if (expectedDefault !== undefined && (expectedDefault !== defaultId || conflict))
      throw Error('默认文档或书籍信息已变化，请重新选择');
    if (old?.id !== previous || !keys.length) throw Error('本书存档已变化，请重新打开朗读');
    let book = list.find((b) => b.id === target);
    if (create) {
      if (book || create.id !== target) throw Error('重复书籍');
      book = { ...create, keys: [], bindings: [] };
      list.push(book);
    }
    if (!book) throw Error('存档已删除，请重新选择');
    if (old) {
      old.bindings = old.bindings?.filter((b) => b !== binding);
      if (old !== book) {
        removeLegacyKeys(old, keys);
        refreshEnabled(old);
      }
    }
    const next = binding ?? bindingFor(keys);
    next.enabled = enabled;
    attach(book, next, keys);
    return { ...book, enabled };
  });
}

export function editStoredBook(id: string, edit: ArchiveEdit) {
  return writeShelf((list) => {
    const book = list.find((b) => b.id === id);
    if (!book) throw Error('档案已删除，请刷新列表');
    applyEdit(book, edit);
    book.version++;
    return book;
  });
}

export function updateBook(book: Book, action: 'create' | 'update' | 'delete', base?: Book) {
  return writeShelf((list) => {
    const idx = list.findIndex((b) => b.id === book.id);
    if (action === 'delete') {
      if (idx >= 0) list.splice(idx, 1);
    } else {
      if (action === 'update' && base && idx >= 0) book = applyChanges(base, book, list[idx]!);
      if (action === 'update' && (idx < 0 || list[idx]!.version !== book.version))
        throw Error('档案已变化，请重新打开朗读');
      if (list.some((b) => b.id !== book.id && book.keys.some((k) => b.keys.includes(k))))
        throw Error('本章已绑定其他档案');
      if (action === 'create' && idx >= 0) throw Error('重复书籍');
      book.version++;
      if (idx < 0) list.push(book);
      else list[idx] = book;
    }
    return book;
  });
}
