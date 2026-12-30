import { browser } from 'wxt/browser';
import { account } from '@/lib/novel/store.ts';
import { setupArchive } from './archive.ts';
import { services, permission, type Provider } from '@/lib/novel/api.ts';
import { rpc } from '@/lib/novel/rpc.ts';

export async function setupNovel(syncSettings: () => Promise<void>) {
  const field = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!;
  const provider = field('provider'),
    model = field('model'),
    key = field('analysisKey'),
    allowed = field('analysisAllowed');
  const status = field('analysisStatus'),
    save = field('analysisSave'),
    clear = field('analysisClear');
  let revision = 0;
  let stored = false;
  async function render(id?: Provider) {
    const rev = ++revision;
    key.value = '';
    allowed.checked = false;
    save.disabled = true;
    status.textContent = '';
    try {
      const data = await account(id);
      if (rev !== revision) return;
      provider.value = data.provider;
      model.value = data.model;
      stored = !!data.key;
      key.placeholder = data.key ? '已保存，留空保留原密钥' : '填写 ' + services[data.provider].name + ' 的 API Key';
      allowed.checked = data.allowed;
      save.disabled = false;
    } catch {
      status.textContent = '读取失败，请清除本服务密钥后重试';
    }
  }
  provider.onchange = () => void render(provider.value as Provider);
  async function submit(remove: boolean) {
    const id = provider.value as Provider;
    const a = { provider: id, key: key.value, model: model.value, allowed: allowed.checked };
    const origins = [permission(id)];
    if (!remove && (!model.value.trim() || (!key.value.trim() && !stored))) {
      status.textContent = '请填写分析密钥和模型';
      return;
    }
    status.textContent = '';
    provider.disabled = save.disabled = clear.disabled = true;
    try {
      if (!remove && a.allowed && !(await browser.permissions.request({ origins }))) throw Error('未授权，配置未更改');
      const result = await rpc({ action: 'save', account: a, clear: remove });
      if (result.error) throw Error(result.error);

      await render(id);
      status.textContent = services[id].name + (remove ? ' 密钥已清除' : a.allowed ? ' 已启用' : ' 已停用');
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : '保存失败';
    } finally {
      provider.disabled = save.disabled = clear.disabled = false;
    }
  }
  save.onclick = () => void submit(false);
  clear.onclick = () => void submit(true);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['novelKey_' + provider.value] && !provider.disabled)
      void render(provider.value as Provider);
  });
  setupArchive(syncSettings);
  await render();
}
