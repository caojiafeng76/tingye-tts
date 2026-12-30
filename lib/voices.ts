export interface Voice {
  id: string;
  name: string;
  speaker: string;
  resourceId: string;
}

export const TTS2_RESOURCE = 'seed-tts-2.0';
export const XIAOHE_V2 = 'zh_female_xiaohe_uranus_bigtts';

const v2 = (name: string, speaker: string): Voice => ({
  id: speaker,
  name,
  speaker,
  resourceId: TTS2_RESOURCE,
});
const v1 = (name: string, speaker: string): Voice => ({
  id: speaker,
  name,
  speaker,
  resourceId: 'seed-tts-1.0',
});

export const VOICE_GROUPS: { label: string; voices: Voice[] }[] = [
  {
    label: '豆包语音合成 2.0',
    voices: [
      v2('甜美桃子 2.0', 'zh_female_tianmeitaozi_uranus_bigtts'),
      v2('小何 2.0', XIAOHE_V2),
      v2('Vivi 2.0', 'zh_female_vv_uranus_bigtts'),
      v2('知性灿灿 2.0', 'zh_female_cancan_uranus_bigtts'),
      v2('爽快思思 2.0', 'zh_female_shuangkuaisisi_uranus_bigtts'),
      v2('邻家女孩 2.0', 'zh_female_linjianvhai_uranus_bigtts'),
      v2('甜美小源 2.0', 'zh_female_tianmeixiaoyuan_uranus_bigtts'),
      v2('清新女声 2.0', 'zh_female_qingxinnvsheng_uranus_bigtts'),
      v2('流畅女声 2.0', 'zh_female_liuchangnv_uranus_bigtts'),
      v2('魅力女友 2.0', 'zh_female_meilinvyou_uranus_bigtts'),
      v2('撒娇学妹 2.0', 'zh_female_sajiaoxuemei_uranus_bigtts'),
      v2('儿童绘本 2.0', 'zh_female_xiaoxue_uranus_bigtts'),
      v2('云舟 2.0', 'zh_male_m191_uranus_bigtts'),
      v2('小天 2.0', 'zh_male_taocheng_uranus_bigtts'),
      v2('刘飞 2.0', 'zh_male_liufei_uranus_bigtts'),
      v2('少年梓辛 2.0', 'zh_male_shaonianzixin_uranus_bigtts'),
      v2('儒雅逸辰 2.0', 'zh_male_ruyayichen_uranus_bigtts'),
      v2('Tim (英文)', 'en_male_tim_uranus_bigtts'),
      v2('Dacey (英文)', 'en_female_dacey_uranus_bigtts'),
    ],
  },
  {
    label: '豆包语音合成 1.0',
    voices: [
      v1('灿灿', 'zh_female_cancan_mars_bigtts'),
      v1('爽快思思', 'zh_female_shuangkuaisisi_moon_bigtts'),
      v1('清新女声', 'zh_female_qingxinnvsheng_mars_bigtts'),
      v1('知性女声', 'zh_female_zhixingnvsheng_mars_bigtts'),
      v1('邻家女孩', 'zh_female_linjianvhai_moon_bigtts'),
      v1('甜美小源', 'zh_female_tianmeixiaoyuan_moon_bigtts'),
      v1('湾湾小何', 'zh_female_wanwanxiaohe_moon_bigtts'),
      v1('温暖阿虎', 'zh_male_wennuanahu_moon_bigtts'),
      v1('渊博小叔', 'zh_male_yuanboxiaoshu_moon_bigtts'),
      v1('阳光青年', 'zh_male_yangguangqingnian_moon_bigtts'),
    ],
  },
];

export const ALL_VOICES: Voice[] = VOICE_GROUPS.flatMap((g) => g.voices);

export const DEFAULT_VOICE_ID = XIAOHE_V2;

export const CUSTOM_VOICE_ID = 'custom';

// 只用于读取历史标识。替换目标都是当前列表中的中文声音。
const replacements = new Map([
  ['tuanzi', 'linjianvhai'],
  ['shaoergushi', 'xiaoxue'],
  ['zhixingnv', 'cancan'],
  ['wenrouxiaoya', 'tianmeixiaoyuan'],
  ['wenroushunv', 'xiaohe'],
  ['qiaopinv', 'shuangkuaisisi'],
  ['xuanyijieshuo', 'liufei'],
  ['shenyeboke', 'm191'],
  ['qingcang', 'ruyayichen'],
  ['youyoujunzi', 'ruyayichen'],
  ['yangguangqingnian', 'taocheng'],
  ['kailangdidi', 'shaonianzixin'],
]);

const retiredPattern = /^multi_(male|female)_(.+)_v3_uranus_bigtts$/i;

export function retiredVoice(id: string) {
  return retiredPattern.test(id.trim());
}

export function retiredResource(id: string) {
  return /^(?:doubao-)?seed-tts-3\.0(?:$|[-.])/i.test(id.trim());
}

/** 原有同名音色优先保留。表外音色尽量避开本书已分配的声音。 */
export function upgradeVoice(id: string, used?: ReadonlySet<string>) {
  const match = retiredPattern.exec(id.trim().toLowerCase());
  if (!match) return id;
  const prefix = 'zh_' + match[1] + '_';
  const name = match[2] === 'xiaohe_taiwan' ? 'xiaohe' : match[2]!;
  const pool = ALL_VOICES.filter((v) => v.resourceId === TTS2_RESOURCE && v.id.startsWith(prefix));
  const same = pool.find((v) => v.id === prefix + name + '_uranus_bigtts');
  if (same) return same.id;
  const preferred = pool.find((v) => v.id === prefix + replacements.get(name) + '_uranus_bigtts') ?? pool[0]!;
  if (!used?.has(preferred.id)) return preferred.id;
  return pool.find((v) => !used.has(v.id))?.id ?? preferred.id;
}

/** 先固定已有音色和同名映射，再按传入优先级分配。原先共享声音的角色继续共享。 */
export function voiceMigration(ids: string[]) {
  const changed = new Map<string, string>();
  const used = new Set<string>();
  for (const id of ids) {
    const match = retiredPattern.exec(id.trim().toLowerCase());
    if (match && replacements.has(match[2]!)) continue;
    const next = upgradeVoice(id);
    used.add(next);
    changed.set(id, next);
  }
  for (const id of ids) {
    if (changed.has(id)) continue;
    const next = upgradeVoice(id, used);
    changed.set(id, next);
    used.add(next);
  }
  return changed;
}
