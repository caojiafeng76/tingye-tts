import { browser } from 'wxt/browser';
import { checkVoice, type Book, type Gender, type Role } from '@/lib/novel/core.ts';
import { describeRole, genderInfo, voiceLocked, voiceGender } from '@/lib/novel/evidence.ts';
import { parseAliases, roleEdit, ROLE_SAMPLE, type ArchiveEdit } from '@/lib/novel/edits.ts';
import { rpc } from '@/lib/novel/rpc.ts';
import { ALL_VOICES, CUSTOM_VOICE_ID } from '@/lib/voices.ts';
import { fillVoices } from '@/lib/voice-options.ts';
import { rolePreview } from './role-preview.ts';
import { plotPanel } from './plot.ts';

function template<T extends HTMLElement = HTMLElement>(id: string) {
  const element = document.querySelector<HTMLTemplateElement>('#' + id)!;
  return document.importNode(element.content.firstElementChild!, true) as T;
}

const voiceNames = new Map(ALL_VOICES.map((v) => [v.id, v.name]));
voiceNames.set(CUSTOM_VOICE_ID, '自定义音色');

function matches(role: Role, term: string) {
  return [role.name, ...role.aliases].some((s) => s.toLowerCase().includes(term));
}

export function setupArchive(syncSettings: () => Promise<void>) {
  const toggle = document.querySelector<HTMLButtonElement>('#listBooks')!;
  const shelf = document.querySelector<HTMLElement>('#books')!;
  let expanded = '';
  let query = '';
  let revision = 0;
  let dirty = false;
  let defaultId: string | null = null;
  const plot = plotPanel(shelf, refresh);
  const preview = rolePreview(syncSettings, () => {
    if (dirty) void refresh();
  });

  // 编辑过程中允许播放器继续收录角色。关闭表单时重读，保存时由后台逐字段核对。
  async function refresh() {
    if (shelf.hidden) return;
    const rev = ++revision;
    const busy = () => preview.busy || plot.saving || !!shelf.querySelector('form');
    dirty = true;
    if (busy()) return;
    const { list, defaultId: selected, error } = await rpc({ action: 'lookup', keys: [], list: true });
    if (shelf.hidden || rev !== revision || busy()) return;
    dirty = false;
    const search = shelf.querySelector<HTMLInputElement>('input[type=search]');
    const focused = search && search === document.activeElement;
    const scroll = shelf.querySelector('.role-list')?.scrollTop ?? 0;
    if (!list) {
      shelf.textContent = error || '无法读取档案，请重新打开';
      return;
    }
    // 本页刚保存的版本已由回执渲染，无需再重建表单、抢走焦点。
    const sameVersion = (book: Book, i: number) => {
      const item = shelf.children[i] as HTMLElement;
      return item.dataset.id === book.id && item.dataset.version === String(book.version);
    };
    defaultId = selected ?? null;
    if (list.length && shelf.childElementCount === list.length && list.every(sameVersion)) {
      shelf.querySelectorAll<HTMLElement>('.book').forEach(renderDefault);
      return;
    }
    if (!list.some((book) => book.id === expanded)) expanded = query = '';
    shelf.replaceChildren(...list.map(card));
    if (!list.length) shelf.textContent = '暂无本机档案';
    const roles = shelf.querySelector('.role-list');
    if (roles) roles.scrollTop = scroll;
    if (focused) {
      const next = shelf.querySelector<HTMLInputElement>('input[type=search]');
      next?.focus({ preventScroll: true });
      next?.setSelectionRange(search.selectionStart, search.selectionEnd);
    }
  }

  function renderDefault(item: HTMLElement) {
    const active = item.dataset.id === defaultId;
    item.querySelector<HTMLElement>('.default-badge')!.hidden = !active;
    const button = item.querySelector<HTMLButtonElement>('.set-default')!;
    button.textContent = active ? '取消默认' : '设为默认文档';
    button.title = active ? '取消默认，保留本书已有的关联' : '未关联且无法识别书名时，开启小说模式直接使用这份档案';
  }

  function card(book: Book) {
    const item = template('bookCard');
    item.dataset.id = book.id;
    item.dataset.version = String(book.version);
    const header = item.querySelector<HTMLElement>('.book-header')!;
    const rename = header.querySelector<HTMLButtonElement>('.rename')!;
    const manage = header.querySelector<HTMLButtonElement>('.manage')!;
    const remove = header.querySelector<HTMLButtonElement>('.delete')!;
    const message = item.querySelector<HTMLElement>('.book-status')!;
    const setDefault = header.querySelector<HTMLButtonElement>('.set-default')!;
    renderDefault(item);
    setDefault.onclick = async () => {
      setDefault.disabled = true;
      const id = defaultId === book.id ? null : book.id;
      const result = await rpc({ action: 'defaultBook', id, previous: defaultId });
      setDefault.disabled = false;
      if (result.defaultId !== id) {
        message.classList.remove('saved');
        message.textContent = result.error ?? '保存失败，请重新选择';
      } else {
        message.textContent = '';
        defaultId = id;
        shelf.querySelectorAll<HTMLElement>('.book').forEach(renderDefault);
      }
      await refresh();
    };
    plot.attach(item, book);
    header.querySelector('.book-title')!.textContent = book.name;
    header.querySelector('.book-meta')!.textContent =
      (book.enabled ? '已开启' : '已关闭') + ' · ' + (book.roles.length - 3) + ' 位人物';

    function bindForm(form: HTMLFormElement, submit: () => ArchiveEdit, close: () => void) {
      const plotToggle = item.querySelector<HTMLButtonElement>('.plot-toggle')!;
      const section = item.querySelector<HTMLElement>('.book-plot');
      plotToggle.disabled = true;
      if (section) section.inert = true;
      const status = form.querySelector<HTMLElement>('[role=status]') ?? message;
      message.classList.remove('saved');
      message.textContent = '';
      const cancel = () => {
        if (form.inert) return;
        preview.stop();
        form.remove();
        plotToggle.disabled = false;
        if (section) section.inert = false;
        close();
        status.textContent = '';
        if (dirty) void refresh();
      };
      form.querySelector<HTMLButtonElement>('.cancel')!.onclick = cancel;
      form.onkeydown = (e) => {
        if (e.key === 'Escape' && !e.isComposing) cancel();
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (form.inert) return;
        preview.stop();
        const edit = submit();
        form.inert = true;
        status.textContent = '正在保存…';
        const res = await rpc({ action: 'archive', id: book.id, edit });
        form.inert = false;
        if (!form.isConnected) return;
        if (!res.book) {
          status.textContent = res.error ?? '保存失败，请重试';
          return;
        }
        if (edit.type === 'createRole') query = edit.name;
        if (edit.type === 'updateRole') {
          const saved = res.book.roles.find((role) => role.roleId === edit.roleId);
          if (saved && !matches(saved, query.trim().toLowerCase())) query = saved.name;
        }
        const scroll = item.querySelector('.role-list')?.scrollTop ?? 0;
        const next = card(res.book);
        item.replaceWith(next);
        const list = next.querySelector('.role-list');
        if (list && edit.type !== 'createRole') list.scrollTop = scroll;
        const note = next.querySelector('.book-status')!;
        note.classList.add('saved');
        note.textContent = edit.type === 'rename' ? '名称已保存' : '角色已保存，从下一片段起生效';
        const target = edit.type === 'rename' ? '.rename' : 'input[type=search]';
        next.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
        if (dirty) void refresh();
      };
    }

    rename.onclick = () => {
      preview.stop();
      const form = template<HTMLFormElement>('renameBook');
      const input = form.querySelector('input')!;
      input.value = book.name;
      header.hidden = true;
      const panel = item.querySelector<HTMLElement>('.book-cast');
      if (panel) panel.inert = true;
      header.after(form);
      input.select();
      bindForm(form, () => ({ type: 'rename', before: book.name, name: input.value }), () => {
        header.hidden = false;
        if (panel) panel.inert = false;
        rename.focus();
      });
    };
    remove.onclick = async () => {
      if (!confirm('删除《' + book.name + '》的剧情记忆、角色、纠正和模式记录？')) return;
      preview.stop();
      remove.disabled = true;
      const res = await rpc({ action: 'book', op: 'delete', book });
      remove.disabled = false;
      if (res.error) {
        message.classList.remove('saved');
        message.textContent = res.error;
      } else {
        item.remove();
        await refresh();
      }
    };

    function showRoles(open: boolean) {
      manage.setAttribute('aria-expanded', String(open));
      manage.textContent = open ? '收起角色' : '角色管理';
      if (!open) {
        item.querySelector('.book-cast')?.remove();
        rename.disabled = remove.disabled = false;
        return;
      }
      const panel = template('bookCast');
      const list = panel.querySelector<HTMLElement>('.role-list')!;
      const search = panel.querySelector('input')!;
      const add = panel.querySelector<HTMLButtonElement>('.add')!;
      panel.querySelector('.sample-hint')!.textContent =
        '试听例句为「' + ROLE_SAMPLE + '」试听会暂停正文，按播放键继续朗读。';
      search.value = query;
      item.append(panel);

      function editRole(trigger: HTMLButtonElement, role?: Role) {
        preview.stop();
        const form = template<HTMLFormElement>('roleForm');
        const name = form.querySelector<HTMLInputElement>('.role-name')!;
        const aliases = form.querySelector<HTMLInputElement>('.aliases')!;
        const sound = form.querySelector<HTMLSelectElement>('.sound')!;
        const gender = form.querySelector<HTMLSelectElement>('.role-gender')!;
        const lock = form.querySelector<HTMLInputElement>('.voice-lock input')!;
        const advice = form.querySelector<HTMLElement>('.role-advice')!;
        const suggest = form.querySelector<HTMLButtonElement>('.suggest')!;
        const listen = form.querySelector<HTMLButtonElement>('.listen')!;
        const status = form.querySelector<HTMLElement>('[role=status]')!;
        const isDefault = !!role && book.roles.indexOf(role) < 3;
        name.parentElement!.hidden = !!role;
        aliases.parentElement!.hidden = isDefault;
        aliases.value = role?.aliases.join('，') ?? '';
        gender.parentElement!.hidden = lock.parentElement!.hidden = isDefault;
        gender.value = role?.manualGender ?? '未知';
        lock.checked = !!role && voiceLocked(role);
        fillVoices(sound);
        sound.value = role?.voice ?? '';
        if (!sound.value) {
          const empty = new Option('请选择音色', '', true, true);
          empty.disabled = true;
          sound.add(empty, 0);
        }
        function updateAdvice() {
          listen.disabled = !sound.value;
          lock.disabled = !sound.value;
          status.textContent = '';
          advice.hidden = true;
          if (isDefault || !sound.value) return;
          const draft: Role = {
            ...role, name: role?.name ?? name.value, aliases: [], voice: sound.value,
            source: lock.checked ? '手动' : '自动',
            manualGender: gender.value === '未知' ? undefined : gender.value as '男' | '女',
          };
          if (sound.value !== role?.voice) delete draft.suggestion;
          checkVoice(book, draft);
          const info = genderInfo(book, draft);
          const current = voiceGender(sound.value);
          const mismatch = info.trusted && current !== '未知' && info.gender !== current;
          const candidate = draft.suggestion;
          const message = advice.querySelector('span')!;
          suggest.hidden = true;
          if (mismatch && lock.checked) {
            message.textContent = '角色性别与当前音色不同。锁定时保留所选声音。';
          } else if (candidate && voiceNames.has(candidate.voice)) {
            const why = candidate.reason === '性别' ? info.source + '确认角色为' + info.gender : '人物特征为' + candidate.reason;
            message.textContent = why + '，建议试听「' + voiceNames.get(candidate.voice) + '」。保存后生效。';
            suggest.hidden = false;
            suggest.onclick = () => {
              preview.stop();
              sound.value = candidate.voice;
              lock.checked = true;
              updateAdvice();
              void preview.play(listen, sound.value, status);
              listen.focus();
            };
          } else return;
          advice.hidden = false;
        }
        updateAdvice();
        gender.onchange = lock.onchange = updateAdvice;
        sound.onchange = () => {
          preview.stop();
          lock.checked = true;
          updateAdvice();
        };
        listen.onclick = () => void preview.play(listen, sound.value, status);
        const controls = [rename, setDefault, remove, add, search, ...list.querySelectorAll<HTMLButtonElement>('.edit')];
        for (const control of controls) control.disabled = true;
        if (role) trigger.closest('.role-row')!.append(form);
        else list.before(form);
        (role ? sound : name).focus();
        const submit = () => roleEdit(role, name.value, sound.value, parseAliases(aliases.value),
          isDefault ? undefined : { gender: gender.value as Gender, locked: lock.checked });
        bindForm(form, submit, () => {
          for (const control of controls) control.disabled = false;
          trigger.focus();
        });
      }

      // 按需创建唯一的音色选择器，搜索只切换行的显隐。
      const roles = [...book.roles.slice(3), ...book.roles.slice(0, 3)];
      const rows = roles.map((role) => {
        const row = template('bookRole');
        row.querySelector('strong')!.textContent = role.name;
        row.querySelector('.role-aliases')!.textContent = role.aliases.join('、');
        if (book.roles.indexOf(role) >= 3) {
          const info = row.querySelector('.role-info')!;
          info.textContent = describeRole(book, role);
          info.classList.toggle('review', role.suggestion?.reason === '性别');
        }
        row.querySelector('.role-voice')!.textContent =
          voiceNames.get(role.voice) ?? (role.voice ? '音色不可用' : '未分配独立音色');
        const listen = row.querySelector<HTMLButtonElement>('.listen')!;
        const edit = row.querySelector<HTMLButtonElement>('.edit')!;
        listen.disabled = !voiceNames.has(role.voice);
        listen.onclick = () => void preview.play(listen, role.voice, row.querySelector<HTMLElement>('[role=status]')!);
        edit.onclick = () => editRole(edit, role);
        list.append(row);
        return { row, role };
      });
      function filter() {
        const term = search.value.trim().toLowerCase();
        let count = 0;
        for (const { row, role } of rows) {
          row.hidden = !matches(role, term);
          if (!row.hidden) count++;
        }
        panel.querySelector('.match-count')!.textContent = count + ' / ' + rows.length;
        panel.querySelector<HTMLElement>('.no-match')!.hidden = !!count;
      }
      add.onclick = () => editRole(add);
      search.oninput = () => {
        preview.stop();
        query = search.value;
        filter();
      };
      filter();
    }
    manage.onclick = () => {
      preview.stop();
      const open = expanded !== book.id;
      if (open) shelf.querySelector<HTMLButtonElement>('.manage[aria-expanded=true]')?.click();
      expanded = open ? book.id : '';
      query = '';
      showRoles(open);
      if (dirty) void refresh();
    };
    if (expanded === book.id) showRoles(true);
    return item;
  }

  toggle.onclick = () => {
    preview.stop();
    shelf.hidden = !shelf.hidden;
    toggle.setAttribute('aria-expanded', String(!shelf.hidden));
    toggle.textContent = shelf.hidden ? '管理小说档案' : '收起小说档案';
    shelf.replaceChildren();
    plot.reset();
    expanded = query = '';
    if (!shelf.hidden) void refresh();
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.novelShelf || changes.novelDefaultBook)) void refresh();
  });
}
