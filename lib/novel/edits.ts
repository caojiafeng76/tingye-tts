import { ALL_VOICES, CUSTOM_VOICE_ID } from '../voices.ts';
import { changeBook, checkVoice, findRole, type Book, type Change, type Gender, type Role } from './core.ts';
import { voiceLocked } from './evidence.ts';

export const ROLE_SAMPLE = '晨雾散了，我们出发吧。';

type Field<T> = { before: T; value: T };
type Preferences = { gender: Gender; locked: boolean };
type RoleEdit =
  | { type: 'createRole'; name: string; voice: string; aliases: string[]; draftVoice?: string; settings?: Preferences }
  | {
      type: 'updateRole';
      roleId: string;
      name: string;
      voice?: Field<string>;
      aliases?: Field<string[]>;
      gender?: Field<Gender>;
      lock?: Field<boolean> & { voice: string };
    };
export type PlotEdit = { type: 'plot'; operation: 'pause' | 'resume' | 'clear'; revision: number };
export type ArchiveEdit = { type: 'rename'; before: string; name: string } | RoleEdit | PlotEdit;
export type PlayerEdit = RoleEdit | Extract<Change, { type: 'fix' }>;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i]);
export function parseAliases(text: string) {
  return [...new Set(text.split(/[,，、]/).map((s) => s.trim()).filter(Boolean))];
}

/** 只提交实际修改的字段。换声时保留打开表单之后自动识别的别名。 */
export function roleEdit(role: Role | undefined, name: string, voice: string, aliases: string[], settings?: Preferences): RoleEdit {
  // 当前片段正在加载时，工具栏可能先看到尚未入档的临时说话人。
  if (!role?.roleId) return { type: 'createRole', name: name.trim(), voice, aliases, draftVoice: role?.voice, settings };
  const gender = role.manualGender ?? '未知';
  const locked = voiceLocked(role);
  return {
    type: 'updateRole',
    roleId: role.roleId,
    name: role.name,
    voice: voice === role.voice ? undefined : { before: role.voice, value: voice },
    aliases: same(role.aliases, aliases) ? undefined : { before: role.aliases, value: aliases },
    gender: settings && settings.gender !== gender ? { before: gender, value: settings.gender } : undefined,
    lock: settings && (voice === role.voice ? settings.locked !== locked : !settings.locked)
      ? { before: locked, value: settings.locked, voice: role.voice }
      : undefined,
  };
}

function conflict(): never {
  throw Error('档案已变化，请重新打开后核对最新内容');
}

/** 书架和播放器共用同一套校验，校验通过后才修改目标对象。 */
export function applyEdit(book: Book, edit: ArchiveEdit | PlayerEdit) {
  if (edit.type === 'plot') {
    const plot = book.plot ?? { revision: 0, chapters: [] };
    if (plot.revision !== edit.revision) conflict();
    if (edit.operation === 'clear') plot.chapters = [];
    else if (edit.operation === 'pause' || edit.operation === 'resume') plot.paused = edit.operation === 'pause';
    else throw Error('未知的剧情记忆操作');
    plot.revision++;
    book.plot = plot;
    return;
  }
  if (edit.type === 'rename') {
    const name = edit.name.trim();
    if (!name || name.length > 80) throw Error('请填写 1 至 80 个字符的档案名称');
    if (book.name !== edit.before && book.name !== name) conflict();
    book.name = name;
    return;
  }
  if (edit.type === 'fix') {
    changeBook(book, edit);
    return;
  }
  const name = edit.name.trim();
  const role = findRole(book, name);
  let voice: string;
  let aliases: string[];
  if (edit.type === 'createRole') {
    if (role && (role.name !== name || role.source !== '自动' || role.voice !== edit.draftVoice))
      throw Error('姓名或别名已被其他角色使用');
    voice = edit.voice;
    aliases = role ? [...role.aliases, ...edit.aliases] : edit.aliases;
  } else {
    if (!role || role.roleId !== edit.roleId || role.name !== name) conflict();
    if (edit.voice && role.voice !== edit.voice.before && role.voice !== edit.voice.value) conflict();
    if (edit.aliases && !same(role.aliases, edit.aliases.before) && !same(role.aliases, edit.aliases.value)) conflict();
    if (edit.aliases && book.roles.indexOf(role) < 3) throw Error('旁白和配角默认声音不支持别名');
    if ((edit.gender || edit.lock) && book.roles.indexOf(role) < 3) throw Error('只能为人物设置性别和锁定声音');
    const gender = role.manualGender ?? '未知';
    if (edit.gender && gender !== edit.gender.before && gender !== edit.gender.value) conflict();
    if (edit.lock && (role.voice !== edit.lock.voice || voiceLocked(role) !== edit.lock.before)) conflict();
    voice = edit.voice?.value ?? role.voice;
    aliases = edit.aliases?.value ?? role.aliases;
  }
  const unchanged = edit.type === 'updateRole' && !edit.voice;
  if (!unchanged && voice !== CUSTOM_VOICE_ID && !ALL_VOICES.some((v) => v.id === voice))
    throw Error('请选择可用的角色音色');
  const gender = edit.type === 'createRole' ? edit.settings?.gender : edit.gender?.value;
  const locked = edit.type === 'createRole' ? edit.settings?.locked : edit.lock?.value;
  if (gender !== undefined && !['男', '女', '未知'].includes(gender)) throw Error('请选择角色性别');
  if (locked && !voice) throw Error('请先选择要锁定的音色');
  if (!unchanged || edit.aliases) changeBook(book, { type: 'role', name, voice, aliases });
  const saved = findRole(book, name)!;
  if (gender === '未知') delete saved.manualGender;
  else if (gender) saved.manualGender = gender;
  if (locked !== undefined) saved.source = locked ? '手动' : '自动';
  checkVoice(book, saved);
}
