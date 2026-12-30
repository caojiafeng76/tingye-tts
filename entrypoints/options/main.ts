import { setupNovel } from './novel.ts';
import { browser } from 'wxt/browser';
import type { Reply, ToBackground } from '@/lib/messages.ts';
import {
  DEFAULT_SETTINGS,
  hasCredentials,
  loadSettings,
  RATES,
  settingsChanged,
  type AuthMode,
  type Settings,
} from '@/lib/settings.ts';
import { CUSTOM_VOICE_ID, XIAOHE_V2 } from '@/lib/voices.ts';
import { fillVoices } from '@/lib/voice-options.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const apiKey = $<HTMLInputElement>('apiKey');
const appId = $<HTMLInputElement>('appId');
const accessToken = $<HTMLInputElement>('accessToken');
const voiceId = $<HTMLSelectElement>('voiceId');
const customSpeaker = $<HTMLInputElement>('customSpeaker');
const customResourceId = $<HTMLInputElement>('customResourceId');
const rate = $<HTMLSelectElement>('rate');
const previewText = $<HTMLTextAreaElement>('previewText');
const previewBtn = $<HTMLButtonElement>('preview');
const previewDefault = $<HTMLButtonElement>('previewDefault');
const status = $<HTMLSpanElement>('status');
const saveStatus = $<HTMLSpanElement>('saveStatus');
const cloudAllowed = $<HTMLInputElement>('cloudAllowed');
const remember = $<HTMLInputElement>('rememberProgress');
const clearProgress = $<HTMLButtonElement>('clearProgress');
const progressStatus = $<HTMLSpanElement>('progressStatus');
const authRadios = document.querySelectorAll<HTMLInputElement>('input[name="authMode"]');

fillVoices(voiceId, '自定义音色 / 声音复刻…');
for (const r of RATES) rate.add(new Option(`${r}×`, String(r)));

function authMode(): AuthMode {
  return ([...authRadios].find((r) => r.checked)?.value as AuthMode) ?? 'apiKey';
}

function syncVisibility(): void {
  const mode = authMode();
  previewDefault.hidden = voiceId.value === XIAOHE_V2;
  for (const el of document.querySelectorAll<HTMLElement>('[data-auth]')) el.hidden = el.dataset.auth !== mode;
  document.querySelector('.custom')!.classList.toggle('show', voiceId.value === CUSTOM_VOICE_ID);
}

function read(): Settings {
  return {
    cloudAllowed: cloudAllowed.checked,
    authMode: authMode(),
    apiKey: apiKey.value.trim(),
    appId: appId.value.trim(),
    accessToken: accessToken.value.trim(),
    voiceId: voiceId.value,
    customSpeaker: customSpeaker.value.trim(),
    customResourceId: customResourceId.value.trim(),
    rememberProgress: remember.checked,
    rate: Number(rate.value),
  };
}

function render(s: Settings): void {
  cloudAllowed.checked = s.cloudAllowed;
  for (const r of authRadios) r.checked = r.value === s.authMode;
  apiKey.value = s.apiKey;
  appId.value = s.appId;
  accessToken.value = s.accessToken;
  voiceId.value = s.voiceId;
  customSpeaker.value = s.customSpeaker;
  customResourceId.value = s.customResourceId;
  rate.value = String(s.rate);
  remember.checked = s.rememberProgress;
  syncVisibility();
}

function setStatus(text: string, kind: 'ok' | 'err' | '' = ''): void {
  status.textContent = text;
  status.className = kind;
}

let latestAction = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let writing = Promise.resolve();
async function persist(settings: Partial<Settings>): Promise<void> {
  const result: Reply | undefined = await browser.runtime.sendMessage({
    to: 'bg',
    type: 'saveOptions',
    settings,
  } satisfies ToBackground);
  if (!result?.ok) throw new Error('设置保存失败，请重试');
}

function flushSave(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  writing = persist(read());
  return writing;
}

async function syncSettings() {
  if (saveTimer === undefined) return writing;
  const action = latestAction;
  try {
    await flushSave();
    if (action === latestAction) saveStatus.textContent = '已保存';
  } catch (error) {
    if (action === latestAction) saveStatus.textContent = '设置保存失败，请重试';
    throw error;
  }
}

function save(immediate = false, message = '已保存'): void {
  const action = ++latestAction;
  setStatus('');
  saveStatus.textContent = '保存中…';
  syncVisibility();
  clearTimeout(saveTimer);
  const commit = async () => {
    try {
      await flushSave();
      if (action === latestAction) saveStatus.textContent = message;
    } catch {
      if (action === latestAction) {
        saveStatus.textContent = '设置保存失败，请重试';
        cloudAllowed.checked = (await loadSettings().catch(() => DEFAULT_SETTINGS)).cloudAllowed;
      }
    }
  };
  if (immediate) void commit();
  else saveTimer = setTimeout(commit, 300);
}

for (const el of [apiKey, appId, accessToken, customSpeaker, customResourceId])
  el.addEventListener('input', () => save());
for (const el of [voiceId, rate, ...authRadios]) el.addEventListener('change', () => save());
cloudAllowed.addEventListener('change', () => save(true, cloudAllowed.checked ? '已允许云端朗读' : '已关闭云端朗读'));
$('clearCredentials').addEventListener('click', () => {
  apiKey.value = appId.value = accessToken.value = '';
  cloudAllowed.checked = false;
  save(true, '已清除凭证并关闭云端朗读');
});
window.addEventListener('pagehide', () => {
  if (saveTimer !== undefined) void flushSave().catch(() => {});
});

previewBtn.addEventListener('click', () => void preview());
previewDefault.addEventListener('click', () => void preview(XIAOHE_V2));

async function preview(override?: string) {
  const s = read();
  if (!s.cloudAllowed) return setStatus('请先允许云端朗读', 'err');
  if (!hasCredentials(s)) return setStatus('请先填写凭证', 'err');
  if (!override && s.voiceId === CUSTOM_VOICE_ID && !s.customSpeaker) return setStatus('请填写自定义音色 ID', 'err');
  const action = ++latestAction;
  previewDefault.disabled = previewBtn.disabled = true;
  setStatus('合成中…');
  const msg: ToBackground = { to: 'bg', type: 'preview', text: previewText.value.trim() || '你好' };
  if (override) msg.voiceId = override;
  try {
    // 输入后立即试听、刷新页面时，不能丢掉还在等待防抖的设置。
    await syncSettings();
    if (action !== latestAction) return;
    const res: Reply | undefined = await browser.runtime.sendMessage(msg);
    if (action !== latestAction) return;
    if (res?.ok) setStatus(override ? '2.0 试听成功，默认音色未变' : '正在播放', 'ok');
    else setStatus(res?.error ?? '试听失败', 'err');
  } catch (e) {
    if (action === latestAction) {
      setStatus(`保存或试听失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  } finally {
    previewDefault.disabled = previewBtn.disabled = false;
  }
}

// 在网页工具栏里改了音色或语速时同步过来（本页正在编辑时不覆盖）
browser.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && settingsChanged(changes) && saveTimer === undefined && !document.hasFocus()) {
    render(await loadSettings());
  }
});

remember.addEventListener('change', async () => {
  try {
    await persist({ rememberProgress: remember.checked });
    progressStatus.textContent = remember.checked ? '已开启续读' : '已关闭续读，已有记录会保留';
  } catch {
    remember.checked = !remember.checked;
    progressStatus.textContent = '保存失败，请重试';
  }
});

clearProgress.addEventListener('click', async () => {
  clearProgress.disabled = true;
  const result: Reply | undefined = await browser.runtime
    .sendMessage({
      to: 'bg',
      type: 'clearProgress',
    } satisfies ToBackground)
    .catch(() => undefined);
  progressStatus.textContent = result?.ok ? '已清空所有阅读进度' : '清空失败，请重试';
  clearProgress.disabled = false;
});

async function renderShortcuts(): Promise<void> {
  const list = $('shortcuts');
  const commands = await browser.commands.getAll();
  list.replaceChildren();
  for (const command of commands) {
    if (!command.description || command.name?.startsWith('_')) continue;
    const label = document.createElement('dt');
    label.textContent = command.description;
    const value = document.createElement('dd');
    const key = document.createElement('kbd');
    key.textContent = command.shortcut || '未设置';
    value.append(key);
    list.append(label, value);
  }
}

$('editShortcuts').addEventListener('click', () => {
  void browser.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
window.addEventListener('focus', () => void renderShortcuts());
try {
  render(await loadSettings());
} catch {
  // 设备上的密钥丢失或密文损坏时，仍允许重新配置。
  render(DEFAULT_SETTINGS);
  saveStatus.textContent = '无法读取本机设置，请重新填写凭证';
}
document.querySelector('main')!.inert = false;
await renderShortcuts();
await setupNovel(syncSettings);
