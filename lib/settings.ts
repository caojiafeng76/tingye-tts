import { browser } from 'wxt/browser';
import { seal, unseal } from './protected-data.ts';
import { ALL_VOICES, CUSTOM_VOICE_ID, DEFAULT_VOICE_ID, type Voice } from './voices.ts';

export type AuthMode = 'apiKey' | 'appToken';

export interface Settings {
  cloudAllowed: boolean;
  /** 新版控制台用 API Key；旧版控制台用 AppID + Access Token */
  authMode: AuthMode;
  apiKey: string;
  appId: string;
  accessToken: string;
  voiceId: string;
  customSpeaker: string;
  customResourceId: string;
  rememberProgress: boolean;
  /** 播放倍速，用 audio.playbackRate 实现，不重新合成 */
  rate: number;
}

export const DEFAULT_SETTINGS: Settings = {
  cloudAllowed: false,
  authMode: 'apiKey',
  apiKey: '',
  appId: '',
  accessToken: '',
  voiceId: DEFAULT_VOICE_ID,
  customSpeaker: '',
  customResourceId: 'seed-tts-2.0',
  rememberProgress: true,
  rate: 1,
};

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];

export function resolveVoice(s: Settings): Voice {
  if (s.voiceId === CUSTOM_VOICE_ID) {
    return {
      id: CUSTOM_VOICE_ID,
      name: '自定义音色',
      speaker: s.customSpeaker.trim(),
      resourceId: s.customResourceId.trim() || 'seed-tts-2.0',
    };
  }
  return ALL_VOICES.find((v) => v.id === s.voiceId) ?? ALL_VOICES.find((v) => v.id === DEFAULT_VOICE_ID)!;
}

export function hasCredentials(s: Settings): boolean {
  return s.authMode === 'apiKey'
    ? s.apiKey.trim() !== ''
    : s.appId.trim() !== '' && s.accessToken.trim() !== '';
}

const privateFields = ['apiKey', 'appId', 'accessToken', 'customSpeaker', 'customResourceId'] as const;

export async function loadSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const settings = { ...DEFAULT_SETTINGS, ...stored } as Settings;
  for (const field of privateFields) {
    const value = stored[field];
    if (value && typeof value === 'object') {
      settings[field] = await unseal<string>(field, value as Awaited<ReturnType<typeof seal>>);
    }
  }
  return settings;
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const data: Record<string, unknown> = { ...patch };
  for (const field of privateFields) {
    if (patch[field]) data[field] = await seal(field, patch[field]);
  }
  await browser.storage.local.set(data);
}

/** 仅在旧版原地升级时调用。只迁移原先存在的字段，不自动开启云端授权。 */
export async function migrateSettings(): Promise<void> {
  const stored = await browser.storage.local.get([...privateFields]);
  const patch: Partial<Settings> = {};
  for (const field of privateFields) {
    const value = stored[field];
    if (typeof value === 'string' && value) patch[field] = value;
  }
  if (Object.keys(patch).length) await saveSettings(patch);
}

/** 阅读进度也使用 local，逐句保存时不应重新加载凭证或覆盖选项页表单。 */
export function settingsChanged(changes: object): boolean {
  return Object.keys(changes).some((key) => Object.hasOwn(DEFAULT_SETTINGS, key));
}
