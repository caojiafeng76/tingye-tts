export interface Voice {
  id: string;
  name: string;
  speaker: string;
  resourceId: string;
}

const v2 = (name: string, speaker: string): Voice => ({
  id: speaker,
  name,
  speaker,
  resourceId: 'seed-tts-2.0',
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
      v2('小何 2.0', 'zh_female_xiaohe_uranus_bigtts'),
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

export const DEFAULT_VOICE_ID = 'zh_female_tianmeitaozi_uranus_bigtts';

export const CUSTOM_VOICE_ID = 'custom';
