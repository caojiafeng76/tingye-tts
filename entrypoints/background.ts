import { browser, type Browser } from 'wxt/browser';
import { HIGHLIGHT_CSS } from '@/lib/highlight-style.ts';
import { defineBackground } from 'wxt/utils/define-background';
import type { ReadMode, Reply, ToBackground, ToContent, ToOffscreen } from '@/lib/messages.ts';
import { hasCredentials, loadSettings, migrateSettings, resolveVoice, saveSettings, settingsChanged } from '@/lib/settings.ts';
import { pageKey, resumeIndex } from '@/lib/progress.ts';
import { clearProgress, migrateProgress, readProgress, saveProgress } from '@/lib/progress-store.ts';

import { novelRequest, permissionsRemoved } from '@/lib/novel/handler.ts';

const OFFSCREEN_URL = '/offscreen.html';
const CONTENT_SCRIPT = '/content-scripts/content.js';

let creating: Promise<void> | null = null;
let consentVersion = 0;
let saving = Promise.resolve();
let lastPreview: { id?: string } | undefined;
// 首次创建 offscreen 可能慢于下一次点击，关闭或换页后不能再发出旧的 load。
let pendingStart: { tabId: number; index: number; resume: boolean } | undefined;

function cancelStart(tabId: number): void {
  if (pendingStart?.tabId === tabId) pendingStart = undefined;
}

async function ensureOffscreen(): Promise<void> {
  if (creating) return creating;
  const url = browser.runtime.getURL(OFFSCREEN_URL);
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
    documentUrls: [url],
  });
  if (contexts.length > 0) return;
  creating ??= browser.offscreen
    .createDocument({
      url,
      // 只有 AUDIO_PLAYBACK 时，Chrome 判定“30 秒没有声音”就会关掉文档（检测不到声音、或暂停稍久都会触发），
      // 播放中途被关会卡死。音频本来就以 Blob URL 播放，加上 BLOBS 后文档不再受 30 秒限制。
      reasons: ['AUDIO_PLAYBACK', 'BLOBS'] as Browser.offscreen.Reason[],
      justification: '合成并播放朗读语音（音频以 Blob URL 播放）',
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function offscreenExists(): Promise<boolean> {
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
  });
  return contexts.length > 0;
}

async function toOffscreen(msg: ToOffscreen, create = true): Promise<unknown> {
  if (create) await ensureOffscreen();
  else if (!(await offscreenExists())) return undefined;
  return browser.runtime.sendMessage(msg);
}

function toTab(tabId: number, msg: ToContent): Promise<unknown> {
  return browser.tabs.sendMessage(tabId, msg);
}

async function activate(tab: Browser.tabs.Tab | undefined, mode: ReadMode): Promise<void> {
  const tabId = tab?.id;
  if (tabId == null) return;
  try {
    const alive = await toTab(tabId, { type: 'ping' }).catch(() => false);
    if (!alive) {
      await browser.scripting.insertCSS({ target: { tabId }, css: HIGHLIGHT_CSS });
      await browser.scripting.executeScript({ target: { tabId }, files: [CONTENT_SCRIPT] });
    }
    await toTab(tabId, { type: 'activate', mode });
  } catch (e) {
    // chrome://、应用商店等页面无法注入
    console.warn('[tingye-tts] 无法在此页面朗读', e);
    await browser.action.setBadgeBackgroundColor({ tabId, color: '#9ca3af' });
    await browser.action.setBadgeText({ tabId, text: '✕' });
    setTimeout(() => browser.action.setBadgeText({ tabId, text: '' }).catch(() => {}), 2000);
  }
}

async function handle(msg: ToBackground, sender: Browser.runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case 'novel':
      return novelRequest(msg.req, sender).catch(() => ({ error: '操作失败，请检查本机存储或密钥设置' }));
    case 'start': {
      if (tabId == null) return;
      lastPreview = undefined;
      if (pendingStart && pendingStart.tabId !== tabId) {
        void toTab(pendingStart.tabId, {
          type: 'playerState',
          state: { status: 'stopped', index: pendingStart.index },
        }).catch(() => {});
      }
      const request = { tabId, index: msg.index, resume: msg.progress === 'resume' };
      pendingStart = request;
      try {
        const config = await loadSettings();
        if (pendingStart !== request) return;
        if (!config.cloudAllowed) return { ok: false, error: 'no-consent' } satisfies Reply;
        if (!hasCredentials(config)) return { ok: false, error: 'no-credentials' } satisfies Reply;
        const url = sender.url ?? sender.tab?.url;
        const remember = msg.progress && config.rememberProgress && !sender.tab?.incognito;
        const [progressKey] = await Promise.all([
          remember && url ? pageKey(url).catch(() => undefined) : undefined,
          ensureOffscreen(),
        ]);
        if (pendingStart !== request) return;
        const mark = progressKey && request.resume ? await readProgress(progressKey).catch(() => undefined) : undefined;
        if (pendingStart !== request) return;
        if (mark && request.resume) request.index = resumeIndex(msg.texts, mark) ?? request.index;
        pendingStart = undefined;
        await browser.runtime.sendMessage({
          to: 'offscreen',
          type: 'load',
          tabId,
          texts: msg.texts,
          index: request.index,
          config,
          progressKey,
          novel: msg.novel,
        } satisfies ToOffscreen);
        return { ok: true } satisfies Reply;
      } finally {
        if (pendingStart === request) pendingStart = undefined;
      }
    }
    case 'control':
      if (tabId == null) return;
      if (msg.action === 'resume') lastPreview = undefined;
      if (msg.action !== 'resume') cancelStart(tabId);
      return (
        (await toOffscreen(
          { to: 'offscreen', type: 'control', tabId, action: msg.action },
          msg.action === 'resume',
        )) ?? {
          ok: false,
          error: 'no-session',
        }
      );
    case 'seek':
      if (tabId == null) return;
      lastPreview = undefined;
      if (pendingStart?.tabId === tabId) {
        pendingStart.index = msg.index;
        pendingStart.resume = false;
        return { ok: true } satisfies Reply;
      }
      return toOffscreen({ to: 'offscreen', type: 'seek', tabId, index: msg.index });
    case 'openOptions':
      await browser.runtime.openOptionsPage();
      return;
    case 'saveOptions': {
      if (sender.url !== browser.runtime.getURL('/options.html')) return { ok: false, error: '无效的设置页' };
      // 即使用户粘贴密钥后马上关闭选项页，也由后台按提交顺序完成加密写入。
      const write = saving.then(() => saveSettings(msg.settings));
      saving = write.catch(() => {});
      await write;
      return { ok: true } satisfies Reply;
    }
    case 'clearProgress':
      await clearProgress();
      return { ok: true } satisfies Reply;
    case 'stopPreview':
      if (lastPreview?.id === msg.previewId) lastPreview = undefined;
      return toOffscreen({ to: 'offscreen', type: 'stopPreview', previewId: msg.previewId }, false);
    case 'preview': {
      const request = { id: msg.previewId };
      lastPreview = request;
      const version = consentVersion;
      const config = await loadSettings();
      if (msg.voiceId) config.voiceId = msg.voiceId;
      if (!config.cloudAllowed) return { ok: false, error: '请先允许云端朗读' } satisfies Reply;
      if (!hasCredentials(config)) return { ok: false, error: '请先填写语音凭证' } satisfies Reply;
      if (!resolveVoice(config).speaker) return { ok: false, error: '请先填写自定义音色 ID' } satisfies Reply;
      await ensureOffscreen();
      if (lastPreview !== request) return { ok: false, error: '试听已取消' } satisfies Reply;
      lastPreview = undefined;
      if (version !== consentVersion) return { ok: false, error: '授权已变更，请重新试听' } satisfies Reply;
      return browser.runtime.sendMessage({
        to: 'offscreen',
        type: 'preview',
        config,
        text: msg.text,
        previewId: msg.previewId,
      } satisfies ToOffscreen);
    }
    case 'playerState':
      // offscreen 没有 tabs API，由这里转发；tab 已不在时让 offscreen 停掉
      toTab(msg.tabId, { type: 'playerState', state: msg.state }).catch(() =>
        toOffscreen({ to: 'offscreen', type: 'tabGone', tabId: msg.tabId }, false),
      );
      if (msg.progress) await saveProgress(msg.progress);
      return;
  }
}

export default defineBackground(() => {
  browser.permissions?.onRemoved?.addListener(({ origins }) => {
    void permissionsRemoved(origins).catch(() => {});
  });
  browser.runtime.onInstalled.addListener(({ reason }) => {
    browser.contextMenus.create({ id: 'read-selection', title: '朗读选中文字', contexts: ['selection'] });
    browser.contextMenus.create({ id: 'read-page', title: '大声朗读此页', contexts: ['page'] });
    if (reason === 'update') {
      saving = migrateSettings().catch(() => console.warn('[tingye-tts] 旧版设置迁移失败'));
      return Promise.all([saving, migrateProgress()]);
    }
  });

  browser.action.onClicked.addListener((tab) => activate(tab, 'auto'));

  browser.commands.onCommand.addListener(async (command, tab) => {
    tab ??= (await browser.tabs.query({ active: true, currentWindow: true }))[0];
    if (command === 'toggle-read-aloud') return activate(tab, 'auto');
    if (tab?.id == null) return;
    // 播放快捷键只控制当前页面已打开的工具栏，不能触发注入或开始读新页面。
    if (command === 'toggle-playback' || command === 'previous-sentence' || command === 'next-sentence') {
      await toTab(tab.id, { type: 'shortcut', action: command }).catch(() => {});
    }
  });

  browser.contextMenus.onClicked.addListener((info, tab) =>
    activate(tab, info.menuItemId === 'read-selection' ? 'selection' : 'page'),
  );

  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const msg = raw as ToBackground;
    if (msg?.to !== 'bg') return;
    handle(msg, sender).then(sendResponse, (e) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies Reply),
    );
    return true;
  });

  // 设置变化（音色、语速、密钥）同步给正在播放的 offscreen
  browser.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || !settingsChanged(changes)) return;
    if (changes.cloudAllowed) {
      consentVersion++;
      if (!changes.cloudAllowed.newValue) pendingStart = undefined;
    }
    const config = await loadSettings();
    await toOffscreen({ to: 'offscreen', type: 'config', config }, false).catch(() => {});
  });

  const tabGone = (tabId: number) => {
    cancelStart(tabId);
    return toOffscreen({ to: 'offscreen', type: 'tabGone', tabId }, false).catch(() => {});
  };
  browser.tabs.onRemoved.addListener(tabGone);
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'loading') void tabGone(tabId);
  });
});
