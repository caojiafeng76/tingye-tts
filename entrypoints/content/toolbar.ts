import type { PlayerStatus } from '@/lib/messages.ts';
import { RATES } from '@/lib/settings.ts';
import { CUSTOM_VOICE_ID, VOICE_GROUPS, upgradeVoice } from '@/lib/voices.ts';
import { NovelControls, novelCss } from './novel.ts';
import { TOOLBAR_TAG } from './extract.ts';

export interface ToolbarHandlers {
  onPlayPause(): void;
  onPrev(): void;
  onNext(): void;
  onRestart(): void;
  onRate(rate: number): void;
  onVoice(voiceId: string): void;
  onSettings(): void;
  onNovel?(): void;
  onClose(): void;
}

export interface Toolbar {
  novel?:NovelControls;
  setStatus(status: PlayerStatus | 'idle', index: number, total: number): void;
  setMessage(text: string, action?: { label: string; run(): void }): void;
  setRate(rate: number): void;
  setVoice(voiceId: string): void;
  destroy(): void;
}

const ICONS = {
  prev: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM9.5 12l8.5 6V6z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.6 7.6 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.6 7.6 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.6 7.6 0 0 0 1.7 1L11 21h4l.4-2.9a7.6 7.6 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z"/></svg>',
};

const CSS_TEXT = `
:host { all: initial; }
.bar {
  --bg: #ffffff; --fg: #1f2328; --muted: #6b7280; --line: #e5e7eb; --hover: #f3f4f6;
  --accent: #e8590c; --accent-fg: #ffffff; --danger: #c92a2a;
  position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
  z-index: 2147483647;
  display: flex; align-items: center; gap: 4px;
  max-width: calc(100vw - 24px); box-sizing: border-box;
  padding: 6px 8px; border-radius: 999px;
  background: var(--bg); color: var(--fg);
  border: 1px solid var(--line);
  box-shadow: 0 6px 24px rgba(0,0,0,.14), 0 1px 3px rgba(0,0,0,.08);
  font: 13px/1.2 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  user-select: none;
}
@media (prefers-color-scheme: dark) {
  .bar { --bg: #23262b; --fg: #e6e6e6; --muted: #9ca3af; --line: #3a3f46; --hover: #30343a; --accent: #ff8a3d; --accent-fg: #1b1b1b; --danger: #ff6b6b; }
}
button {
  all: unset; box-sizing: border-box; cursor: pointer;
  width: 32px; height: 32px; border-radius: 999px;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--fg);
}
button:hover { background: var(--hover); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button svg { width: 18px; height: 18px; fill: currentColor; }
button.play { width: 36px; height: 36px; background: var(--accent); color: var(--accent-fg); }
button.play:hover { filter: brightness(1.08); background: var(--accent); }
button.play.loading svg { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .35; } }
.sep { width: 1px; height: 20px; background: var(--line); margin: 0 4px; }
select {
  all: unset; box-sizing: border-box; cursor: pointer;
  height: 30px; line-height: 30px; padding: 0 22px 0 10px; border-radius: 8px;
  background: var(--hover) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E") no-repeat right 8px center / 8px;
  color: var(--fg); max-width: 150px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
select option, select optgroup { background: var(--bg); color: var(--fg); }
.rate { width: 70px; }
.progress { color: var(--muted); font-variant-numeric: tabular-nums; padding: 0 6px; white-space: nowrap; }
.restart { width: auto; padding: 0 8px; color: var(--accent); white-space: nowrap; }
.restart:disabled { opacity: .45; cursor: default; }
.msg { color: var(--danger); padding: 0 6px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msg:empty, .msg-action:empty { display: none; }
.msg-action { all: unset; cursor: pointer; color: var(--accent); text-decoration: underline; padding: 0 4px; white-space: nowrap; width: auto; height: auto; }
@media (max-width: 640px) { .voice, .progress { display: none; } }
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

function iconButton(cls: string, icon: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, icon);
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

export function createToolbar(h: ToolbarHandlers, init: { rate: number; voiceId: string }): Toolbar {
  const host = document.createElement(TOOLBAR_TAG);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = new CSSStyleSheet();
  style.replaceSync(CSS_TEXT+novelCss);
  shadow.adoptedStyleSheets = [style];

  const bar = el('div', 'bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '大声朗读');

  const prev = iconButton('', ICONS.prev, '上一句', h.onPrev);
  const play = iconButton('play', ICONS.play, '播放', h.onPlayPause);
  const next = iconButton('', ICONS.next, '下一句', h.onNext);

  const rate = el('select', 'rate');
  rate.title = '语速';
  for (const r of RATES) rate.add(new Option(`${r}×`, String(r)));
  rate.addEventListener('change', () => h.onRate(Number(rate.value)));

  const voice = el('select', 'voice');
  voice.title = '音色';
  for (const g of VOICE_GROUPS) {
    const og = el('optgroup');
    og.label = g.label;
    for (const v of g.voices) og.append(new Option(v.name, v.id));
    voice.append(og);
  }
  voice.add(new Option('自定义音色', CUSTOM_VOICE_ID));
  voice.addEventListener('change', () => h.onVoice(voice.value));

  const progress = el('span', 'progress');
  const restart = el('button', 'restart');
  restart.textContent = '从头';
  restart.title = '从第一句重新朗读';
  restart.addEventListener('click', h.onRestart);
  const msg = el('span', 'msg');
  const msgAction = el('button', 'msg-action');
  let msgRun: (() => void) | null = null;
  msgAction.addEventListener('click', () => msgRun?.());

  bar.append(
    prev, play, next, el('span', 'sep'), rate, voice, progress, restart, msg, msgAction, el('span', 'sep'),
    iconButton('', ICONS.gear, '设置', h.onSettings),
    iconButton('', ICONS.close, '关闭朗读', h.onClose),
  );
  shadow.append(bar);
  // 不让工具栏上的点击、按键冒泡到页面（避免触发点句跳转或页面快捷键）
  for (const type of ['click', 'mousedown', 'mouseup', 'keydown', 'keyup', 'keypress']) {
    bar.addEventListener(type, (e) => e.stopPropagation());
  }
  document.documentElement.append(host);

  const tb: Toolbar = {
    novel:h.onNovel?new NovelControls(bar,voice,h.onNovel,h.onSettings):undefined,
    setStatus(status, index, total) {
      const active = status === 'playing' || status === 'loading';
      play.innerHTML = active ? ICONS.pause : ICONS.play;
      play.title = active ? '暂停' : '播放';
      play.setAttribute('aria-label', play.title);
      play.classList.toggle('loading', status === 'loading');
      progress.textContent = total > 0 ? `${Math.min(index + 1, total)} / ${total}` : '';
      restart.disabled = !total;
      if (status !== 'error') tb.setMessage('');
    },
    setMessage(text, action) {
      msg.textContent = text;
      msg.title = text;
      msgAction.textContent = action?.label ?? '';
      msgRun = action?.run ?? null;
    },
    setRate(r) {
      rate.value = String(r);
      if (rate.value !== String(r)) {
        rate.add(new Option(`${r}×`, String(r)));
        rate.value = String(r);
      }
    },
    setVoice(id) {
      voice.value = upgradeVoice(id);
    },
    destroy() {
      host.remove();
    },
  };
  tb.setRate(init.rate);
  tb.setVoice(init.voiceId);
  return tb;
}
