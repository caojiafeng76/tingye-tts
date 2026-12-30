import { browser } from 'wxt/browser';
import { split, newBook, type Book, type Novel, type Current, type Role } from '@/lib/novel/core.ts';
import { parseAliases, roleEdit, ROLE_SAMPLE, type PlayerEdit } from '@/lib/novel/edits.ts';
import { rpc } from '@/lib/novel/rpc.ts';
import { chapterHint } from '@/lib/novel/chapter.ts';
import { novelTitle } from '@/lib/novel/identity.ts';
import { ALL_VOICES, CUSTOM_VOICE_ID } from '@/lib/voices.ts';
import { describeRole, genderInfo } from '@/lib/novel/evidence.ts';
import { fillVoices } from '@/lib/voice-options.ts';
import type { Sentence } from './segment.ts';
import type { Reply } from '@/lib/messages.ts';

export const novelCss = `
.bar {flex-wrap:wrap;justify-content:center;border-radius:24px;width:max-content}
.bar [hidden]{display:none!important}
.novel,.changeArchive,.manage,.novelSettings,.cast button{width:auto;padding:0 9px;white-space:nowrap}
.changeArchive{color:var(--accent);background:var(--hover)}
.changeArchive span{max-width:min(10em,24vw);overflow:hidden;text-overflow:ellipsis;color:var(--fg);margin-right:6px}
.cast .apply:disabled{opacity:.55;cursor:default}
.novel,.cast button{background:var(--hover)}
.manage,.novelSettings,.cast mark{color:var(--accent)}
.novelHint{color:var(--muted);max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width: 480px) {
  .bar:has(.changeArchive:not([hidden])){gap:2px;padding-inline:5px}
  .bar:has(.changeArchive:not([hidden])) .sep{display:none}
  .bar:has(.changeArchive:not([hidden])) .rate{width:62px}
  .bar:has(.changeArchive:not([hidden]))::after{content:'';flex-basis:100%;order:1}
  .bar:has(.changeArchive:not([hidden])) :is(.novel,.changeArchive,.manage,.novelHint,.novelSettings){order:2}
  .bar:has(.changeArchive:not([hidden])) .novelHint{flex:1;min-width:0}
}
.cast{position:absolute;top:calc(100% + 8px);width:min(354px,calc(100vw - 24px));max-height:calc(100dvh - 150px);overflow:auto;background:var(--bg);border:1px solid var(--line);padding:16px;box-sizing:border-box;border-radius:18px;box-shadow:0 6px 24px #0002;line-height:1.6;overflow-wrap:anywhere}
.cast input,.cast select{display:block;color:var(--fg);border:1px solid var(--line);box-sizing:border-box;max-width:none;width:100%;height:34px;border-radius:8px;font:inherit;padding:6px 10px;margin:4px 0 10px}
.cast input{background:var(--bg)}
.cast select:focus-visible{outline:2px solid var(--accent)}
.cast p{max-height:110px;overflow:auto;color:var(--muted);user-select:text}
.cast mark{background:var(--hover);font-weight:600}
.cast small,.cast output{display:block;color:var(--muted);margin-top:6px}
.cast button{margin-right:5px}
.cast button.dismiss{float:right;font-size:18px;width:32px}
.cast button.apply,.cast button.fix{background:var(--accent);color:var(--accent-fg)}
.cast .recommend{padding:10px 12px;border-left:3px solid var(--accent);border-radius:8px;background:var(--hover);margin:10px 0}
.cast .recommend p{margin:0 0 8px;color:var(--fg)}
.cast .recommend button{background:var(--bg);margin:2px 4px 2px 0}
.cast .recommend button:disabled{opacity:.55}
.cast details{margin:6px 0;color:var(--muted);font-size:12px}
.cast summary{cursor:pointer}
.cast hr{border:none;border-top:1px solid var(--line);margin:14px 0}
`;

export class NovelControls {
  private book?: Book;
  private revision = 0;
  private state?: Current;
  private keys: string[] = [];
  private texts: string[] = [];
  private degraded = false;
  private run = '';
  private toggle = document.createElement('button');
  private change = document.createElement('button');
  private archiveName = document.createElement('span');
  private title?: string;
  private conflict = false;
  private choosing = false;
  private manage = document.createElement('button');
  private panel = document.createElement('section');
  private syncEditor?: () => void;
  private hint = document.createElement('span');
  private settings = document.createElement('button');
  constructor(
    bar: HTMLElement,
    private voice: HTMLSelectElement,
    private restart: () => void,
    onSettings: () => void,
  ) {
    const { toggle, change, manage, panel, settings, hint } = this;
    toggle.className = 'novel';
    toggle.title = '小说模式';
    toggle.onclick = async () => {
      if (!this.texts.length) return;
      toggle.disabled = true;
      try {
        if (this.book) await this.switch(!this.book.enabled);
        else if (this.keys.length) await this.choose();
        else await this.create(this.title || document.title || '当前小说');
      } finally {
        toggle.disabled = false;
      }
    };
    change.className = 'changeArchive';
    change.append(this.archiveName, '改变存档');
    change.onclick = () => this.choosing ? this.close() : void this.choose();
    manage.className = 'manage';
    manage.textContent = '角色管理';
    manage.onclick = () => (panel.hidden || this.choosing ? this.editor() : this.close());
    settings.textContent = '去设置';
    settings.className = 'novelSettings';
    settings.onclick = onSettings;
    hint.className = 'novelHint';
    panel.className = 'cast';
    panel.setAttribute('aria-label', '小说角色管理');
    panel.onkeydown = (e) => {
      if (e.key === 'Escape') this.close();
    };
    bar.insertBefore(toggle, voice);
    toggle.after(change, manage, hint, settings, panel);
    this.close();
    this.render();
  }
  private close() {
    this.syncEditor = undefined;
    this.panel.inert = false;
    this.change.disabled = this.manage.disabled = false;
    if (!this.panel.hidden && this.panel.matches(':focus-within'))
      (this.manage.hidden ? this.toggle : this.choosing ? this.change : this.manage).focus();
    this.choosing = false;
    this.toggle.removeAttribute('aria-expanded');
    this.change.setAttribute('aria-expanded', 'false');
    this.panel.hidden = true;
    this.panel.replaceChildren();
    this.manage.setAttribute('aria-expanded', 'false');
  }
  private render() {
    const active = !!this.book?.enabled;
    this.voice.hidden = active;
    this.manage.hidden = !active;
    this.change.hidden = !active || !this.keys.length;
    this.archiveName.textContent = this.book?.name ?? '';
    this.change.title = '当前存档：' + (this.book?.name ?? '');
    this.manage.textContent = this.book?.roles.some((r) => r.suggestion) ? '角色管理 · 换声建议' : '角色管理';
    this.toggle.textContent = active ? '关闭小说' : '小说模式';
    this.toggle.setAttribute('aria-pressed', String(active));
    const p = this.state?.part;
    const recovered = !!p && !p.notice && this.degraded;
    if (p) this.degraded = !!p.notice && p.notice !== '手动指定';
    const info = this.state?.notice || p?.notice || (recovered ? '已恢复分角色朗读' : this.run && !p ? '正在分析' : '');
    this.hint.textContent = active ? [p?.character ?? p?.role, p?.tone, info].filter(Boolean).join(' · ') : '';
    this.hint.title = this.hint.textContent;
    this.settings.hidden = !active || !info || !/配置|密钥|授权/.test(info);
  }
  private warn(message: string) {
    this.hint.textContent = this.hint.title = message;
  }
  async init(sentences: Sentence[], page: boolean) {
    const revision = ++this.revision;
    this.close();
    this.state = this.book = undefined;
    this.run = '';
    this.texts = sentences.map((s) => s.text);
    this.keys = [];
    this.title = undefined;
    this.conflict = false;
    this.render();
    this.toggle.disabled = !sentences.length;
    if (!sentences.length || !page || browser.extension?.inIncognitoContext) return;
    this.toggle.disabled = true;
    const directory = document.querySelector<HTMLAnchorElement>('a[rel="index"],a[rel="up"]')?.href;
    const metadata = document.querySelector<HTMLMetaElement>(
      'meta[property="og:novel:book_name"],meta[name="og:novel:book_name"],meta[name="book_name"]',
    )?.content;
    this.title = novelTitle(metadata, document.title, document.querySelector('h1')?.textContent ?? '');
    const res = await rpc({ action: 'identify', directory, title: this.title });
    if (revision !== this.revision) return;
    this.toggle.disabled = false;
    this.keys = res.keys ?? [];
    this.conflict = !!res.conflict;
    this.book = res.book;
    this.render();
    if (res.error) this.warn(res.error);
  }
  async session(sentences: Sentence[]): Promise<Novel | undefined> {
    if (!this.book?.enabled) return;
    const revision = this.revision;
    if (this.keys.length) {
      const { book } = await rpc({ action: 'lookup', keys: this.keys });
      if (revision !== this.revision) return;
      this.book = book;
      if (!this.book?.enabled) {
        this.render();
        return;
      }
    }
    const chapter = this.keys.length ? await chapterHint(
      location.href,
      (document.querySelector('h1')?.textContent ?? '') + ' ' + document.title,
      document.querySelector<HTMLAnchorElement>('link[rel~=prev],a[rel~=prev]')?.href,
    ) : undefined;
    if (revision !== this.revision || !this.book?.enabled) return;
    this.state = undefined;
    this.run = crypto.getRandomValues(new Uint32Array(4)).join('-');
    this.render();
    return {
      run: this.run,
      book: this.book,
      chapter,
      page: this.keys[0] ?? '',
      paragraphs: sentences.map((s) => s.paragraph ?? 0),
    };
  }
  update(current?: Current) {
    if (!current || current.run !== this.run) return false;
    this.state = current;
    this.renderDiagnostics();
    if (this.book) {
      this.book.roles = current.roles;
      this.book.relations = current.relations;
      this.book.name = current.bookName;
      const heading = this.panel.querySelector('strong');
      if (!this.choosing && this.keys.length && heading) heading.textContent = current.bookName;
      this.syncEditor?.();
    }
    this.render();
    return true;
  }
  private async create(name: string, automatic = false) {
    const book = newBook(name.trim().slice(0, 80) || '临时朗读', this.keys, this.voice.value);
    await this.switch(true, book.id, { create: book, expectedDefault: automatic ? null : undefined });
  }
  private async switch(enable: boolean, target = this.book!.id, options: { create?: Book; expectedDefault?: string | null } = {}) {
    const revision = this.revision;
    if (this.keys.length) {
      const res = await rpc({
        action: 'bind', keys: this.keys, previous: this.book?.id, target, enabled: enable, ...options,
      });
      if (revision !== this.revision) return;
      if (!res.book) {
        const output = this.panel.querySelector('output');
        if (output) output.textContent = res.error ?? '保存失败';
        else this.warn(res.error ?? '保存失败');
        return;
      }
      this.book = res.book;
    } else this.book = { ...(options.create ?? this.book!), enabled: enable };
    if (!this.toggle.isConnected) return;
    this.revision++;
    this.run = '';
    this.state = undefined;
    this.toggle.disabled = false;
    this.close();
    this.render();
    this.restart();
  }
  private show(html: string, choosing = false) {
    this.close();
    this.choosing = choosing;
    const box = this.panel;
    box.setAttribute('aria-label', choosing ? '选择小说存档' : '小说角色管理');
    box.innerHTML =
      '<button class="dismiss" aria-label="关闭面板">×</button>' + html + '<output role="status"></output>';
    box.hidden = false;
    box.querySelector('button')!.onclick = () => this.close();
    box.querySelector('button')!.focus();
    (choosing && this.book ? this.change : choosing ? this.toggle : this.manage).setAttribute('aria-expanded', 'true');
  }
  private async choose() {
    const revision = this.revision;
    this.change.disabled = true;
    const { choices: list, defaultId, error } = await rpc({ action: 'lookup', keys: [], list: true });
    if (revision !== this.revision || !this.toggle.isConnected) return;
    this.change.disabled = false;
    if (!list) return this.warn(error ?? '读取存档失败');
    const current = this.book;
    const preferred = list.find((b) => b.id === defaultId);
    // 已有关联和手动换档始终优先。新站同名仅预选，确认前不写入关联。
    if (!current && !this.conflict) {
      if (preferred && !this.title) return this.switch(true, preferred.id, { expectedDefault: preferred.id });
      if (!preferred && this.keys.length > 1) return this.create(this.title || document.title || '当前小说', true);
    }
    const suggested = !current && !this.conflict && preferred && this.title === preferred.name ? preferred : undefined;
    this.show(
      '<strong></strong><small></small><select aria-label="选择存档"></select><input maxlength="80" placeholder="存档名称" aria-label="新存档名称"><button class="apply"></button><button class="cancel">取消</button>', true,
    );
    const box = this.panel,
      select = box.querySelector('select')!,
      input = box.querySelector('input')!;
    const apply = box.querySelector<HTMLButtonElement>('.apply')!;
    box.querySelector('strong')!.textContent = current ? '改变存档' : '选择小说存档';
    const pageOnly = this.keys.length === 1;
    box.querySelector('small')!.textContent = pageOnly ? '未识别到书名或编号，只关联当前页。'
      : this.conflict && !current ? '书籍信息有冲突，请选择本书的档案。'
      : suggested ? '书名与默认文档相同，请确认是否沿用。确认后会记住这本书。'
      : !current && this.title ? '请为《' + this.title + '》选择或新建档案，默认文档保持不变。'
      : '更改后，重听旧章和收听新章都会使用所选存档。';
    apply.textContent = current ? (pageOnly ? '本页使用此档案' : '本书使用此档案') : '开启小说模式';
    box.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => this.close();
    const counts = new Map<string, number>();
    for (const b of list) counts.set(b.name, (counts.get(b.name) ?? 0) + 1);
    for (const b of list) {
      const suffix = counts.get(b.name)! > 1 ? ' · ' + b.id.slice(-6) : '';
      const tag = (b.id === current?.id ? '（当前）' : '') + (b.id === defaultId ? '（默认文档）' : '');
      select.add(new Option(b.name + suffix + tag, b.id));
    }
    select.add(new Option('＋ 新建存档', ''));
    select.value = current?.id ?? suggested?.id ?? '';
    input.value = (this.title || document.title).slice(0, 80) || '当前小说';
    const syncSelection = () => {
      input.hidden = !!select.value;
      apply.disabled = select.value === current?.id;
    };
    select.onchange = syncSelection;
    syncSelection();
    select.focus();
    apply.onclick = async () => {
      if (revision !== this.revision) return;
      box.inert = true;
      this.toggle.disabled = this.change.disabled = this.manage.disabled = true;
      try {
        if (select.value) await this.switch(true, select.value);
        else await this.create(input.value);
      } finally {
        if (this.panel.contains(apply)) {
          box.inert = false;
          this.toggle.disabled = this.change.disabled = this.manage.disabled = false;
          apply.focus();
        }
      }
    };
  }
  private renderDiagnostics() {
    const box = this.panel.querySelector('details');
    if (!box) return;
    const rows = this.state?.diagnostics ?? [];
    box.hidden = !rows.length;
    box.querySelector('div')!.replaceChildren(
      ...rows.map((r) => {
        const row = document.createElement('div');
        row.textContent = [r.result, r.pieces + ' 个片段', r.elapsedMs + ' 毫秒'].join(' · ');
        return row;
      }),
    );
  }
  private editor() {
    const book = this.book!,
      p = this.state?.part,
      run = this.run;
    this.show(
      '<strong></strong><small class="detail"></small><details hidden><summary>最近的分析记录</summary><div></div></details><div class="correction"><p></p><label>这段的说话人<select class="speaker"></select></label><div><button class="fix">仅改这段</button><button class="replay">修改并重听</button></div></div><hr><label>整本书的角色<select class="role"></select></label><input class="name" placeholder="新角色姓名" aria-label="新角色姓名" maxlength="32"><label>角色音色<select class="sound"></select></label><div class="recommend" hidden><p class="reason"></p><button class="audition">试听推荐</button><button class="accept" disabled>确认换声</button></div><input class="aliases" placeholder="别名，用逗号分隔" aria-label="别名"><div><button class="listen">试听</button><button class="apply">保存角色</button></div>',
    );
    const box = this.panel;
    const field = (selector: string) => box.querySelector<HTMLInputElement>(selector)!;
    const select = (cls: string) => box.querySelector<HTMLSelectElement>(cls)!;
    const role = select('.role'),
      speaker = select('.speaker'),
      sound = select('.sound');
    const aliases = field('.aliases'),
      name = field('.name'),
      out = field('output');
    field('strong').textContent = this.keys.length ? book.name : '临时角色 · 仅本次有效';
    const actual = p?.voice === CUSTOM_VOICE_ID ? '自定义音色' : ALL_VOICES.find((v) => v.id === p?.voice)?.name;
    const gender = p?.gender && (p.character || p.role !== '旁白') ? '判断为' + p.gender : undefined;
    field('.detail').textContent = [this.hint.textContent, gender, actual, p?.reason].filter(Boolean).join(' · ');
    this.renderDiagnostics();
    field('.correction').hidden = !p;
    if (p) {
      const [i, j] = p.id.split('.').map(Number);
      const text = this.texts[i!]!;
      const parts = split(text, i!);
      const before =
        parts
          .slice(0, j)
          .map((v) => v.text)
          .join('') ||
        this.texts[i! - 1] ||
        '';
      const after =
        parts
          .slice(j! + 1)
          .map((v) => v.text)
          .join('') ||
        this.texts[i! + 1] ||
        '';
      const focus = document.createElement('mark');
      focus.textContent = p.text;
      field('p').append(before.slice(-40), focus, after.slice(0, 40));
    }
    role.add(new Option('＋ 新建角色', ''));
    speaker.add(new Option('恢复自动判断', ''));
    const roleOptions = new Map<string, HTMLOptionElement>();
    const syncChoices = () => {
      for (const r of book.roles) {
        let option = roleOptions.get(r.name);
        if (!option) {
          option = new Option(r.name, r.name);
          role.add(option, role.length - 1);
          roleOptions.set(r.name, option);
          speaker.add(new Option(r.name, r.name), speaker.length - 1);
        }
        const label = r.name + (r.suggestion ? ' · 换声建议' : '');
        if (option.text !== label) option.text = label;
      }
    };
    syncChoices();
    role.value = speaker.value = p?.character ?? p?.role ?? '旁白';
    fillVoices(sound);
    const unassigned = new Option('未分配独立音色', '');
    unassigned.disabled = true;
    sound.add(unassigned, 0);
    let revision = 0;
    const accept = field('.accept');
    const identity = document.createElement('small');
    role.parentElement!.after(identity);
    let heardVoice = '';
    const displaySuggestion = () => {
      revision++;
      field('.listen').disabled = !sound.value;
      accept.disabled = true;
      heardVoice = '';
      const r = book.roles.find((v) => v.name === role.value);
      const suggestion = r?.suggestion;
      const voice = ALL_VOICES.find((v) => v.id === suggestion?.voice);
      field('.recommend').hidden = !voice || !suggestion || sound.value !== r?.voice;
      identity.textContent = r && book.roles.indexOf(r) >= 3 ? describeRole(book, r) : '';
      const info = genderInfo(book, r);
      const reason = suggestion?.reason === '性别'
        ? info.source + '确认角色为' + info.gender + '，与当前音色不一致'
        : '原文提示人物特征为“' + suggestion?.reason + '”';
      field('.reason').textContent = voice && suggestion ? reason + '，可试听' + voice.name + '。确认前保留原声。' : '';
    };
    let original: Role | undefined;
    const render = () => {
      const r = book.roles.find((v) => v.name === role.value);
      original = r;
      aliases.value = r?.aliases.join('，') ?? '';
      aliases.hidden = !!r && book.roles.indexOf(r) < 3;
      name.hidden = !!r;
      sound.value = r?.voice ?? this.voice.value;
      unassigned.hidden = !!sound.value;
      displaySuggestion();
    };
    role.onchange = render;
    sound.onchange = displaySuggestion;
    render();
    const openedRevision = revision;
    let waitingForPart = !p;
    // 设置页换声时同步已打开的面板。保留用户尚未提交的输入和对应的冲突检查基准。
    this.syncEditor = () => {
      // 网络预取可能早于首段实际播放。只在用户尚未操作时把空面板定位到首段。
      if (waitingForPart && this.state?.part) {
        waitingForPart = false;
        if (revision === openedRevision && !box.querySelector('select:focus, input:focus, details[open]')) {
          this.editor();
          return;
        }
      }
      syncChoices();
      if (!original || sound.value !== original.voice || aliases.value !== original.aliases.join('，')) return;
      const latest = book.roles.find((r) => r.name === role.value);
      if (latest && JSON.stringify(latest) !== JSON.stringify(original)) render();
    };
    const save = async (edit: PlayerEdit, replay = false) => {
      revision++;
      accept.disabled = true;
      const result = await rpc({ action: 'edit', run, edit, replay });
      if (run !== this.run || !out.isConnected) return;
      if (result.error) {
        out.textContent = result.error;
        return;
      }
      if (result.book) {
        Object.assign(book, result.book);
      }
      if (edit.type !== 'fix') {
        syncChoices();
        if (edit.type === 'createRole' && !role.value) {
          speaker.value = role.value = edit.name;
        }
        if (role.value === edit.name) render();
        this.render();
        out.textContent = '已保存，下个片段起生效';
      } else this.close();
    };
    field('.apply').onclick = () =>
      void save(roleEdit(original, role.value || name.value, sound.value, parseAliases(aliases.value)));
    for (const cls of ['.fix', '.replay'])
      field(cls).onclick = () => void save({ type: 'fix', name: speaker.value, key: p!.key }, cls === '.replay');
    const preview = async (recommended: boolean) => {
      const selected = role.value;
      const candidate = book.roles.find((r) => r.name === selected)?.suggestion;
      const voiceId = recommended ? candidate?.voice : sound.value;
      if (!voiceId) return;
      const token = ++revision;
      accept.disabled = true;
      const res: Reply = await browser.runtime.sendMessage({
        to: 'bg',
        type: 'preview',
        voiceId,
        text: ROLE_SAMPLE,
      });
      if (token !== revision || selected !== role.value || run !== this.run || !out.isConnected) return;
      if (res?.ok && recommended && book.roles.find((r) => r.name === selected)?.suggestion?.voice === voiceId) {
        accept.disabled = false;
        heardVoice = voiceId;
      }
      out.textContent = res?.ok ? '试听中，按播放继续正文' : (res?.error ?? '试听失败');
    };
    field('.listen').onclick = () => preview(false);
    field('.audition').onclick = () => preview(true);
    accept.onclick = () => {
      const r = book.roles.find((v) => v.name === role.value);
      if (accept.disabled || !r?.suggestion || heardVoice !== r.suggestion.voice) return;
      void save(roleEdit(original, r.name, r.suggestion.voice, r.aliases));
    };
  }
}
