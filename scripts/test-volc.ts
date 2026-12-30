// 用你的火山凭证直接调一次接口，验证音色可用并把结果存成 mp3。
// 用法（Node 23.6+ 可直接运行 .ts）：
//   VOLC_API_KEY=xxx node scripts/test-volc.ts [speaker] [resourceId] [out.mp3]
//   VOLC_APP_ID=xxx VOLC_ACCESS_TOKEN=yyy node scripts/test-volc.ts ...
import { ALL_VOICES, DEFAULT_VOICE_ID, TTS2_RESOURCE } from '../lib/voices.ts';
import { writeFileSync } from 'node:fs';
import { synthesize } from '../lib/tts/volc.ts';

const speaker = process.argv[2] ?? DEFAULT_VOICE_ID;
const resourceId =
  process.argv[3] ?? ALL_VOICES.find((voice) => voice.speaker === speaker)?.resourceId ?? TTS2_RESOURCE;
const out = process.argv[4] ?? 'volc-test.mp3';
const { VOLC_API_KEY, VOLC_APP_ID, VOLC_ACCESS_TOKEN } = process.env;

if (!VOLC_API_KEY && !(VOLC_APP_ID && VOLC_ACCESS_TOKEN)) {
  console.error('请设置 VOLC_API_KEY，或 VOLC_APP_ID + VOLC_ACCESS_TOKEN');
  process.exit(1);
}

const started = Date.now();
const blob = await synthesize('早晨的第一班渡船靠了岸，风把水面的倒影轻轻折了起来。', {
  auth: VOLC_API_KEY ? { apiKey: VOLC_API_KEY } : { appId: VOLC_APP_ID, accessToken: VOLC_ACCESS_TOKEN },
  speaker,
  resourceId,
});
writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
console.log(`OK ${speaker} (${resourceId}) → ${out}，${blob.size} 字节，耗时 ${Date.now() - started}ms`);
