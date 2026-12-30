import type { Book, Gender, Role } from './core.ts';
import { ALL_VOICES } from '../voices.ts';

export type KnownGender = Exclude<Gender, '未知'>;
export type Age = '儿童' | '少年' | '青年' | '中年' | '老年';
export interface GenderInfo {
  gender: Gender;
  source: '手动' | '原文' | '亲属关系' | 'AI 推测' | '证据冲突' | '未确认';
  trusted: boolean;
}

export function voiceGender(id: string): Gender {
  const speaker = ALL_VOICES.find((v) => v.id === id)?.speaker;
  if (speaker?.includes('_male_')) return '男';
  if (speaker?.includes('_female_')) return '女';
  return '未知';
}

/** 「甲的哥哥是乙」只说明乙的身份。师父、老师等称呼不提供性别证据。 */
export function kinGender(title: string): Gender {
  if (/^(哥哥|弟弟|父亲|儿子|丈夫|师兄|师弟)$/.test(title)) return '男';
  if (/^(姐姐|妹妹|母亲|女儿|妻子|师姐|师妹)$/.test(title)) return '女';
  return '未知';
}

/** 音色和姓名都不能证明人物性别。只把明确、一致的证据作为下次分析的已知事实。 */
export function genderInfo(book: Book, role?: Role): GenderInfo {
  if (role?.manualGender) return { gender: role.manualGender, source: '手动', trusted: true };
  const evidence = new Set<Gender>();
  if (role?.gender) evidence.add(role.gender);
  if (role?.roleId) {
    for (const link of book.relations ?? []) {
      if (link.to !== role.roleId) continue;
      const g = kinGender(link.title);
      if (g !== '未知') evidence.add(g);
    }
  }
  if (evidence.size > 1 || evidence.has('未知')) return { gender: '未知', source: '证据冲突', trusted: false };
  for (const gender of evidence)
    return { gender, source: role?.gender ? '原文' : '亲属关系', trusted: true };
  if (role?.inferredGender) return { gender: role.inferredGender, source: 'AI 推测', trusted: false };
  return { gender: '未知', source: '未确认', trusted: false };
}

export function voiceLocked(role: Role) {
  // 旧版不区分自动与手动时，已有的绑定按用户选择保护。
  return !!role.voice && role.source !== '自动';
}

export function describeRole(book: Book, role: Role) {
  const { gender, source } = genderInfo(book, role);
  const info = [gender === '未知' ? '性别' + source : gender + '（' + source + '）'];
  if (role.age) info.push(role.age);
  if (role.profile && !(role.age && (role.profile === '年长' || role.profile === '年轻')))
    info.push(role.profile);
  if (voiceLocked(role)) info.push('音色已锁定');
  if (role.suggestion?.reason === '性别') info.push('建议核对配音');
  return info.join(' · ');
}
