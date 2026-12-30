import type { Book } from '@/lib/novel/core.ts';
import type { PlotEdit } from '@/lib/novel/edits.ts';
import { position, recap } from '@/lib/novel/plot.ts';
import { rpc } from '@/lib/novel/rpc.ts';

/** 档案刷新时尽量保留正在看的章节。章节和剧情一律作为纯文本显示。 */
export function plotPanel(shelf: HTMLElement, refresh: () => Promise<void>) {
  let open = '';
  let selected = '';
  let saving = false;

  function attach(item: HTMLElement, book: Book) {
    const toggle = item.querySelector<HTMLButtonElement>('.plot-toggle')!;
    const chapters = book.plot?.chapters ?? [];
    const paused = !!book.plot?.paused;
    function render() {
      const panel = document.importNode(document.querySelector<HTMLTemplateElement>('#bookPlot')!.content.firstElementChild!, true);
      const pause = panel.querySelector<HTMLButtonElement>('.plot-pause')!;
      const clear = panel.querySelector<HTMLButtonElement>('.plot-clear')!;
      const select = panel.querySelector<HTMLSelectElement>('.plot-chapter')!;
      const status = panel.querySelector<HTMLElement>('.plot-status')!;
      const body = panel.querySelector<HTMLElement>('.plot-body')!;
      const count = chapters.length;
      panel.querySelector('strong')!.textContent = paused ? '剧情记忆已暂停' : count ? '已记录 ' + count + ' 章' : '还没有剧情记忆';
      panel.querySelector('.plot-explain')!.textContent = paused
        ? '保留已存剧情。暂停期间不再记录，也不把前情发给分析服务。'
        : '在小说模式中听完关键片段后自动记录。分析时会参考相关前情，清空剧情会保留角色和音色。';
      pause.textContent = paused ? '恢复记忆' : '暂停记忆';
      clear.disabled = body.hidden = !count;
      for (const [i, c] of chapters.entries()) {
        const title = c.number !== undefined ? '第 ' + c.number + ' 章' : c.route !== undefined ? '章节编号 ' + c.route : '第 ' + (i + 1) + ' 个记录页';
        select.add(new Option(title, c.page + '/' + c.first), 0);
      }
      function show() {
        const chapter = chapters[count - 1 - select.selectedIndex];
        if (!chapter) return;
        const notes = chapter.notes;
        panel.querySelector('.plot-summary')!.textContent = recap(notes) || notes.slice(-2).map((n) => n.text).join('。');
        const rows = notes.filter((n) => n.kind !== '摘要').map((n) => {
          const row = document.createElement('li');
          const label = document.createElement('span');
          const at = document.createElement('small');
          label.textContent = n.kind;
          at.textContent = '第 ' + (position(n).index - chapter.first + 1) + ' 句';
          row.append(label, document.createTextNode(n.text), at);
          return row;
        });
        panel.querySelector('ol')!.replaceChildren(...rows);
      }
      select.value = selected;
      if (select.selectedIndex < 0 && count) select.selectedIndex = 0;
      select.onchange = () => {
        selected = select.value;
        show();
      };
      show();
      async function change(operation: PlotEdit['operation']) {
        if (saving) return;
        if (operation === 'clear' && !confirm('清空《' + book.name + '》的剧情记忆？角色、音色和阅读进度将保留。')) return;
        saving = pause.disabled = clear.disabled = true;
        const result = await rpc({ action: 'archive', id: book.id, edit: {
          type: 'plot', operation, revision: book.plot?.revision ?? 0,
        } });
        saving = pause.disabled = false;
        clear.disabled = !count;
        if (result.error) status.textContent = result.error;
        else if (operation === 'clear') selected = '';
        await refresh();
      }
      pause.onclick = () => void change(paused ? 'resume' : 'pause');
      clear.onclick = () => void change('clear');
      item.querySelector('.book-status')!.after(panel);
    }
    function update() {
      const active = book.id === open;
      toggle.setAttribute('aria-expanded', String(active));
      toggle.textContent = active ? '收起剧情' : '剧情记忆';
      if (active) render();
      else item.querySelector('.book-plot')?.remove();
    }
    toggle.onclick = () => {
      if (saving) return;
      const next = book.id === open ? '' : book.id;
      if (next && open) shelf.querySelector<HTMLButtonElement>('.plot-toggle[aria-expanded=true]')?.click();
      open = next;
      selected = '';
      update();
    };
    update();
  }
  return {
    attach,
    reset: () => { open = selected = ''; },
    get saving() { return saving; },
  };
}
