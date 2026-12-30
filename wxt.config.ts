import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: '听页 · 网页朗读',
    description: '朗读网页正文或选中文字，逐句高亮，支持切换音色、调速和断点续读。需自备火山引擎豆包语音凭证，云端合成可能产生费用。独立开发的第三方扩展。',
    minimum_chrome_version: '116',
    permissions: ['storage', 'offscreen', 'contextMenus', 'activeTab', 'scripting'],
    optional_host_permissions: ['https://api.openai.com/*', 'https://api.deepseek.com/*'],
    host_permissions: ['https://openspeech.bytedance.com/*'],
    action: { default_title: '大声朗读 (Ctrl+Shift+U)' },
    commands: {
      'toggle-read-aloud': {
        suggested_key: { default: 'Ctrl+Shift+U' },
        description: '开始 / 停止大声朗读',
      },
      'toggle-playback': {
        suggested_key: { default: 'Alt+Shift+K' },
        description: '暂停 / 继续朗读',
      },
      'previous-sentence': {
        suggested_key: { default: 'Alt+Shift+Left' },
        description: '朗读上一句',
      },
      'next-sentence': {
        suggested_key: { default: 'Alt+Shift+Right' },
        description: '朗读下一句',
      },
    },
  },
});
