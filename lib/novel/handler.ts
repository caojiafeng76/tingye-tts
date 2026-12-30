import { browser, type Browser } from 'wxt/browser';
import { analyzeBatch, permission } from './api.ts';
import { identity } from './identity.ts';
import { account, bindBook, bookList, editStoredBook, lookupBook, saveAccount, setDefaultBook, updateBook } from './store.ts';
import type { ToOffscreen } from '../messages.ts';
import type { Request, Response } from './rpc.ts';

const pending = new Map<string, AbortController>();
let changes = Promise.resolve();
let invalidKey = false;
let cooldown = 0;
let revision = 0;
const refresh = async () => {
  revision++;
  invalidKey = false;
  cooldown = 0;
  for (const c of pending.values()) c.abort();
  await browser.runtime.sendMessage({ to: 'offscreen', type: 'analysisChanged' }).catch(() => {});
};

export async function permissionsRemoved(origins?: string[]) {
  if (!origins?.length) return;
  const active = await account();
  if (active.allowed && origins.includes(permission(active.provider))) await refresh();
}

export async function novelRequest(r: Request, sender: Browser.runtime.MessageSender): Promise<Response> {
  const player = sender.url === browser.runtime.getURL('/offscreen.html');
  const options = sender.url?.split(/[?#]/)[0] === browser.runtime.getURL('/options.html');
  if (r.action === 'save' && options) {
    const task = changes.then(async () => {
      const active = (await account().catch(() => undefined))?.provider;
      await saveAccount(r.account, r.clear);
      if (!r.clear || active === r.account.provider) await refresh();
      if (r.clear || !r.account.allowed)
        await browser.permissions.remove({ origins: [permission(r.account.provider)] }).catch(() => false);
    });
    changes = task.catch(() => {});
    await task;
    return {};
  }
  if (r.action === 'identify' && sender.url && !sender.tab?.incognito) {
    const keys = await identity(sender.url, r.directory, r.title);
    return { keys, ...(await lookupBook(keys, true)) };
  }
  if (r.action === 'bind' && sender.tab && !sender.tab.incognito) {
    try {
      return { book: await bindBook(r.keys, r.previous, r.target, r.enabled, r.create, r.expectedDefault) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '存档保存失败' };
    }
  }
  if (r.action === 'lookup') {
    if (sender.tab?.incognito && !options) return {};
    if (r.list) {
      const { list, defaultId } = await bookList();
      // 网页只需要候选名称，角色、纠正和剧情在选定档案后再取。
      if (!options) return { choices: list.map(({ id, name }) => ({ id, name })), defaultId };
      return { list, defaultId };
    }
    return lookupBook(r.keys);
  }
  if (r.action === 'defaultBook' && options) {
    try {
      return { defaultId: await setDefaultBook(r.id, r.previous) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '无法保存默认文档' };
    }
  }
  if (r.action === 'archive' && options) {
    try {
      const contexts = await browser.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
      });
      if (contexts.length) {
        // 只有明确没有本书会话才回退到书架。响应丢失时不能再次提交。
        const result: Response & { inactive?: boolean } = await browser.runtime.sendMessage({
          to: 'offscreen', type: 'archive', id: r.id, edit: r.edit,
        } satisfies ToOffscreen);
        if (!result?.inactive) return result ?? { error: '播放器未响应，请重新打开档案核对' };
      }
      return { book: await editStoredBook(r.id, r.edit) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '档案保存失败，请重新打开核对' };
    }
  }
  if (r.action === 'book' && (player || options || (sender.tab && !sender.tab.incognito))) {
    const book = await updateBook(r.book, r.op, player ? r.base : undefined);
    if (r.op === 'delete' || !book.enabled)
      await browser.runtime.sendMessage({ to: 'offscreen', type: 'bookClosed', id: book.id }).catch(() => {});
    return { book };
  }
  if (r.action === 'edit' && sender.tab?.id != null) {
    return browser.runtime.sendMessage({ ...r, to: 'offscreen', type: 'edit', tabId: sender.tab.id });
  }
  if (!player) return { error: '无效请求' };
  if (r.action === 'cancel') {
    pending.get(r.id)?.abort();
    return {};
  }
  if (r.action !== 'analyze') return { error: '无效操作' };
  if (invalidKey) return { error: '请检查分析密钥' };
  if (Date.now() < cooldown) return { error: '分析限流' };
  const ctrl = new AbortController();
  const rev = revision;
  pending.set(r.id, ctrl);
  const timeout = setTimeout(() => ctrl.abort(new DOMException('分析超时', 'TimeoutError')), 30_000);
  try {
    const cfg = await account();
    if (!cfg.allowed || !cfg.key) return { error: '请配置小说分析' };
    const origin = permission(cfg.provider);
    if (!(await browser.permissions.contains({ origins: [origin] }))) return { error: '请授权分析服务' };
    ctrl.signal.throwIfAborted();
    const result = await analyzeBatch(cfg, r.batch, ctrl.signal);
    ctrl.signal.throwIfAborted();
    return result;
  } catch (e) {
    if (rev !== revision || ctrl.signal.aborted)
      return { error: ctrl.signal.reason?.name === 'TimeoutError' ? '分析超时' : '分析已取消' };
    const hint = e instanceof Error ? e.message : '';
    if (hint === '请检查分析密钥') invalidKey = true;
    if (hint === '分析限流') cooldown = Date.now() + 30000;
    return { error: invalidKey || hint === '分析限流' ? hint : '分析暂不可用' };
  } finally {
    clearTimeout(timeout);
    pending.delete(r.id);
  }
}
