import { browser } from 'wxt/browser';
import type { PreviewEnded, Reply, ToBackground } from '@/lib/messages.ts';
import { ROLE_SAMPLE } from '@/lib/novel/edits.ts';

/** 试听由后台独占。用请求编号隔离不同设置页、连续点击和迟到的播放回执。 */
export function rolePreview(syncSettings: () => Promise<void>, onIdle: () => void) {
  let active: { id: string; button: HTMLButtonElement; label: string } | undefined;

  function reset() {
    if (!active) return;
    active.button.textContent = active.label;
    active.button.classList.remove('playing');
    active = undefined;
    onIdle();
  }

  function stop() {
    if (!active) return;
    const previewId = active.id;
    reset();
    void browser.runtime.sendMessage({ to: 'bg', type: 'stopPreview', previewId } satisfies ToBackground).catch(() => {});
  }

  browser.runtime.onMessage.addListener((raw) => {
    const msg = raw as PreviewEnded;
    if (msg?.to === 'options' && msg.type === 'previewEnded' && msg.previewId === active?.id) reset();
  });
  window.addEventListener('pagehide', stop);

  async function play(button: HTMLButtonElement, voiceId: string, status: HTMLElement) {
    const cancel = button === active?.button;
    stop();
    if (cancel || !voiceId) return;
    const id = crypto.randomUUID();
    active = { button, id, label: button.textContent! };
    status.textContent = '';
    button.textContent = '取消试听';
    button.classList.add('playing');
    try {
      await syncSettings();
      if (id !== active?.id) return;
      const reply: Reply | undefined = await browser.runtime.sendMessage({
        to: 'bg', type: 'preview', previewId: id, voiceId, text: ROLE_SAMPLE,
      } satisfies ToBackground);
      if (id !== active?.id) return;
      if (!reply?.ok) throw Error(reply?.error ?? '试听失败，请重试');
      button.textContent = '停止试听';
    } catch (e) {
      if (id !== active?.id) return;
      status.textContent = e instanceof Error ? e.message : '试听失败，请重试';
      reset();
    }
  }

  return {
    play,
    stop,
    get busy() {
      return !!active;
    },
  };
}
