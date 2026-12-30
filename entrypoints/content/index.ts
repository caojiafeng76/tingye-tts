import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import type {
  ControlAction,
  PlaybackShortcut,
  PlayerState,
  ReadMode,
  Reply,
  ToBackground,
  ToContent,
} from '@/lib/messages.ts';
import { DEFAULT_SETTINGS } from '@/lib/settings.ts';
import { currentSelection, extractPage, extractRange, startIndex } from './extract.ts';
import { highlight, startScrollTracking, stopScrollTracking } from './highlight.ts';
import type { Sentence } from './segment.ts';
import { createToolbar, type Toolbar } from './toolbar.ts';

// 由 background 在用户触发时通过 scripting.executeScript 注入，不常驻所有页面
export default defineContentScript({
  matches: [],
  registration: 'runtime',
  main(ctx) {
    const reader = new Reader();
    browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
      const msg = raw as ToContent;
      switch (msg.type) {
        case 'ping':
          sendResponse(true);
          break;
        case 'activate':
          void reader.activate(msg.mode);
          break;
        case 'shortcut':
          reader.shortcut(msg.action);
          break;
        case 'playerState':
          reader.onPlayerState(msg.state);
          break;
      }
    });
    ctx.onInvalidated(() => reader.close());
    addEventListener('pagehide', () => reader.close());
  },
});

function send(msg: ToBackground): Promise<Reply | undefined> {
  return browser.runtime.sendMessage(msg).catch((e: unknown) => ({
    ok: false as const,
    error: e instanceof Error ? e.message : String(e),
  }));
}

class Reader {
  private toolbar: Toolbar | null = null;
  private sentences: Sentence[] = [];
  private index = 0;
  private readingPage = false;
  private status: PlayerState['status'] | 'idle' = 'idle';

  async activate(mode: ReadMode): Promise<void> {
    // 图标 / 快捷键再次触发 = 关闭；右键菜单则重新开始
    if (this.toolbar && mode === 'auto') return this.close();
    if (this.toolbar) void send({ to: 'bg', type: 'control', action: 'stop' });
    await this.open();

    const selection = currentSelection(document);
    this.readingPage = mode !== 'selection';
    if (mode === 'selection') {
      // 右键菜单触发后选区可能已消失，不能扩大到整页朗读。
      this.sentences = selection ? extractRange(document, selection) : [];
      this.index = 0;
    } else {
      this.sentences = extractPage(document);
      this.index = startIndex(this.sentences, mode === 'auto' ? selection : null, window);
    }
    selection && document.getSelection()?.removeAllRanges();

    const current = this.sentences;
    if (this.toolbar?.novel) await this.toolbar.novel.init(current, this.readingPage);
    if (current !== this.sentences) return;
    if (this.sentences.length === 0) {
      highlight(null);
      this.setStatus('idle');
      this.toolbar?.setMessage(mode === 'selection' ? '未获取到可朗读的选区，请重新选择文字' : '没有找到可朗读的文字');
      return;
    }
    await this.start(this.index, this.readingPage && !(mode === 'auto' && selection));
  }

  shortcut(action: PlaybackShortcut): void {
    if (!this.toolbar || !this.sentences.length) return;
    if (action === 'toggle-playback') void this.playPause();
    else void this.seek(this.index + (action === 'previous-sentence' ? -1 : 1));
  }

  private async open(): Promise<void> {
    if (this.toolbar) return;
    // 工具栏只读写播放偏好，不加载凭证和阅读记录。
    const s = await browser.storage.local.get(['rate', 'voiceId']);
    this.toolbar = createToolbar(
      {
        onPlayPause: () => this.shortcut('toggle-playback'),
        onPrev: () => this.shortcut('previous-sentence'),
        onNext: () => this.shortcut('next-sentence'),
        onNovel: () => void this.switchMode(),
        onRestart: () => void this.seek(0),
        onRate: (rate) => void browser.storage.local.set({ rate }),
        onVoice: (voiceId) => void browser.storage.local.set({ voiceId }),
        onSettings: () => void send({ to: 'bg', type: 'openOptions' }),
        onClose: () => this.close(),
      },
      { rate: Number(s.rate ?? DEFAULT_SETTINGS.rate), voiceId: String(s.voiceId ?? DEFAULT_SETTINGS.voiceId) },
    );
    browser.storage.onChanged.addListener(this.onStorage);
    document.addEventListener('click', this.onPageClick);
    startScrollTracking();
  }

  close(): void {
    if (!this.toolbar) return;
    void send({ to: 'bg', type: 'control', action: 'stop' });
    highlight(null);
    this.toolbar.destroy();
    this.toolbar = null;
    this.sentences = [];
    this.status = 'idle';
    browser.storage.onChanged.removeListener(this.onStorage);
    document.removeEventListener('click', this.onPageClick);
    stopScrollTracking();
  }

  private async switchMode() {
    const sentences = this.sentences;
    const paused = this.status === 'paused';
    await this.control('stop');
    if (this.sentences !== sentences) return;
    if (paused) this.setStatus('paused');
    else await this.start(this.index);
  }

  private async start(index: number, resume = false): Promise<void> {
    const sentences = this.sentences;
    if (!sentences[index]) return;
    this.index = index;
    this.setStatus('loading');
    // 恢复进度时等播放器回报实际起点，避免先滚到视口再滚到断点。
    if (!resume) highlight(sentences[index].range);
    const msg: ToBackground = { to: 'bg', type: 'start', texts: sentences.map((s) => s.text), index };
    if (this.toolbar?.novel) {
      const novel = await this.toolbar.novel.session(sentences);
      if (!this.stillLoading(sentences, index)) return;
      if (novel) msg.novel = novel;
    }
    if (this.readingPage) msg.progress = resume ? 'resume' : 'track';
    const res = await send(msg);
    if (sentences === this.sentences && res && !res.ok) this.showError(res.error);
  }

  private async playPause(): Promise<void> {
    if (!this.sentences.length) return;
    switch (this.status) {
      case 'playing':
      case 'loading':
        this.setStatus('paused');
        await this.control('pause');
        break;
      case 'ended':
        await this.start(0);
        break;
      case 'stopped':
      case 'idle':
        await this.start(this.index);
        break;
      default: // paused / error
        await this.resume();
    }
  }

  private async resume(): Promise<void> {
    const sentences = this.sentences;
    const index = this.index;
    this.setStatus('loading');
    if (!(await this.control('resume')) && this.stillLoading(sentences, index)) await this.start(index);
  }

  /** 等待后台回复时，用户可能已经关掉朗读、暂停或切到另一句。 */
  private stillLoading(sentences: Sentence[], index: number): boolean {
    return this.sentences === sentences && this.index === index && this.status === 'loading';
  }

  private async seek(index: number): Promise<void> {
    if (index < 0 || index >= this.sentences.length) return;
    const sentences = this.sentences;
    this.index = index;
    this.setStatus('loading');
    highlight(this.sentences[index]!.range);
    const res = await send({ to: 'bg', type: 'seek', index });
    if (!res?.ok && this.stillLoading(sentences, index)) await this.start(index);
  }

  /** 返回 false 表示 offscreen 那边已经没有这个会话 */
  private async control(action: ControlAction): Promise<boolean> {
    const res = await send({ to: 'bg', type: 'control', action });
    return !!res?.ok;
  }

  onPlayerState(state: PlayerState): void {
    if (!this.toolbar || !this.sentences.length) return;
    // 换档时旧会话的停止通知可能晚于新会话的加载，不能覆盖新档的进度或暂停状态。
    if (state.novel && this.toolbar.novel && !this.toolbar.novel.update(state.novel)) return;
    this.index = state.index;
    switch (state.status) {
      case 'loading':
      case 'playing':
      case 'paused':
        highlight(this.sentences[state.index]?.range ?? null);
        break;
      case 'ended':
        highlight(null);
        this.index = 0;
        break;
      case 'error':
        this.showError(state.error ?? '未知错误');
        return;
    }
    this.setStatus(state.status);
  }

  private setStatus(status: PlayerState['status'] | 'idle'): void {
    this.status = status;
    this.toolbar?.setStatus(status, this.index, this.sentences.length);
  }

  private showError(error: string): void {
    this.setStatus('error');
    const openSettings = { label: '去设置', run: () => void send({ to: 'bg', type: 'openOptions' }) };
    if (error === 'no-consent') this.toolbar?.setMessage('请先在设置中允许云端朗读', openSettings);
    else if (error === 'no-credentials') this.toolbar?.setMessage('请先填写火山引擎 API Key', openSettings);
    else this.toolbar?.setMessage(error, /鉴权|音色|资源/.test(error) ? openSettings : undefined);
  }

  private onStorage = (changes: Record<string, { newValue?: unknown }>, area: string): void => {
    if (area !== 'local') return;
    if (changes.rate?.newValue != null) this.toolbar?.setRate(Number(changes.rate.newValue));
    if (changes.voiceId?.newValue != null) this.toolbar?.setVoice(String(changes.voiceId.newValue));
  };

  /** 点击正文中的句子跳到那里 */
  private onPageClick = (e: MouseEvent): void => {
    if (e.button !== 0 || !this.sentences.length) return;
    if (!document.getSelection()?.isCollapsed) return;
    const target = e.target as Element | null;
    if (target?.closest('a, button, input, textarea, select, label, [contenteditable], [role="button"]')) return;
    const pos = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (!pos) return;
    const i = this.sentences.findIndex((s) => s.range.isPointInRange(pos.offsetNode, pos.offset));
    if (i >= 0 && i !== this.index) void this.seek(i);
  };
}
