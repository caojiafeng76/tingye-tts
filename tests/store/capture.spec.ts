import { expect } from '@playwright/test';
import { test } from '../e2e/extension.ts';

const folder = 'store/images/';
const size = { width: 1280, height: 800 };

const coast = (night: boolean) => {
  const [sky, horizon, sun, far, near, sea, ink, light] = night
    ? ['#14223f','#796587','#fff4ca','#424368','#28344d','#25567b','#0d2136','#ffb870']
    : ['#a1e0e9','#ffdea6','#ff793d','#9fbfae','#478e92','#5ca7b0','#164757','#ffe4ac'];
  const stars = Array.from({ length: 64 }, (_, i) =>
    `<circle cx="${(i*713)%960}" cy="${(i*i*19+13*i)%106}" r="${i%4===0?1.4:.6}" fill="#fff" opacity=".65"/>`).join('');
  const glints = Array.from({length:64}, (_,i) =>
    `<rect x="${(i*83)%960}" y="${139+(i*31)%96}" width="${(i*43)%56+4}" height="1.4" rx="1" fill="${i%4===0?ink:light}" opacity=".${i%3+2}"/>`).join('');
  return `<svg viewBox="0 0 960 232" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="${horizon}"/></linearGradient>
    <linearGradient id="water" x2="0" y2="1"><stop stop-color="${night?'#a38893':'#f7d495'}"/><stop offset=".48" stop-color="${sea}"/><stop offset="1" stop-color="${near}"/></linearGradient></defs>
    <path d="M0 0H960V146H0Z" fill="url(#sky)"/>${night?stars:''}
    <circle cx="605" cy="85" r="${night?31:52}" fill="${sun}"/>
    <path d="M0 48L114 69L195 111L338 98L400 125L482 119L529 134L653 125L770 77L960 58V162H0" fill="${far}"/>
    <path d="M0 77L81 65L159 108L244 101L316 133L424 141H0ZM647 140L762 114L816 76L868 101L960 54V144Z" fill="${near}"/>
    <path d="M0 138H960V232H0Z" fill="url(#water)"/>${glints}
    <path d="M550 145H662M575 152H636M566 156H648M598 161H640M585 169H615M589 179H628M582 187H604M602 193H619M586 201H611M587 215H635" stroke="${sun}" stroke-width="3" stroke-linecap="round" opacity=".85"/>
    <path d="M0 90L77 110L164 149L213 157L290 191L363 207L414 232H0ZM788 179L840 157L902 147L960 106V190L729 194Z" fill="${ink}"/>
    <g transform="translate(169 67)">
      <path d="M-11 84L-6 8H6L11 92Z" fill="#fff4d5"/><path fill="#dd552d" d="M-8 28H8V43H-8ZM-10 62H10V76H-10Z"/>
      <path d="M-10 12V-1L0-9L10-1V12Z" fill="${ink}"/><path d="M-6 1H6V9H-6Z" fill="${light}"/>
      <path d="M-14 12H14M0-8V-15" stroke="${ink}" stroke-width="3"/>${night?'<path d="M7 2L353 -42V41L7 9Z" fill="#fff4ca" opacity=".15"/>':''}
    </g>
    <g transform="translate(459 168)"><path d="M-24 0L23 0L12 8H-16Z" fill="${ink}"/><path fill="#fff4d7" d="M-4-4V-43L-24-4ZM0-4V-36L16-4Z"/></g>
    <path d="M319 52Q326 52 332 59Q338 50 347 50M361 34Q366 34 370 39Q375 33 380 33M738 64Q742 64 746 69Q749 64 754 64" fill="none" stroke="${night?light:ink}" stroke-width="2.5" stroke-linecap="round"/>
  </svg>`;
};

function article(night: boolean) {
  const paragraphs = night ? [
    '过了最后一座小岛，甲板上的人渐渐少了。船身轻轻一晃，身后的港口便缩成一串橘色的小点，最后消失在雾里。',
    '灯塔每隔十秒亮一次，把整片海照出了一条路。',
    '我站在背风的一侧，看浪花沿着船舷向后退。远处有艘渔船慢慢靠近，船尾亮着一盏小灯，在水面上轻轻摇晃。',
    '白天我认得每一处海湾。到了夜里，只剩下那束光，告诉我离家还有多远。',
  ] : [
    '清晨六点，我搭上了去岛上的第一班船。甲板还挂着露水，几只海鸥跟了上来，和船一起驶出安静的港湾。',
    '太阳刚刚越过山脊，海面上便铺开了一条金色的小路。',
    '船长把窗户推开一半，朝岸边挥了挥手。我顺着他的目光望过去，在红白相间的灯塔下面，发现了一座小小的房子。',
    '后来我才知道，那里住着岛上最后一位守塔人。每到早班船经过，他都会在门前等一会儿。',
  ];
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
  body {margin:0;background:${night?'#111e31':'#fffefb'};color:${night?'#edf4ff':'#183544'};font-family:"Microsoft YaHei",sans-serif}
  main {width:920px;margin:0 auto;padding-top:97px}
  header {display:flex;justify-content:space-between;align-items:baseline}
  h1 {font-size:39px;letter-spacing:2px;margin:0 0 24px;line-height:1.35}
  span {font:600 15px "Microsoft YaHei";color:${night?'#adcadb':'#48727f'};letter-spacing:2px}
  svg {display:block;width:100%;border-radius:12px;margin-bottom:24px}
  p {font-size:22px;line-height:1.95;letter-spacing:.3px;margin:0 0 17px}
  </style><main><header><h1>${night?'夜航，穿过海峡':'去海岛的第一班船'}</h1><span>海岸随笔 &nbsp; / &nbsp; ${night?'夜航篇':'晨光篇'}</span></header>
  ${coast(night)}${paragraphs.map(p=>'<p>'+p+'</p>').join('')}</main></html>`;
}

// 用真实的扩展副本渲染工具栏和高亮，仅语音服务器和文章由测试环境提供。
test('生成商店截图', async ({ extension }) => {
  const options = await extension.options();
  await options.setViewportSize(size);
  await options.emulateMedia({ colorScheme: 'light' });
  await options.locator('main:not([inert])').waitFor();
  for (const night of [false, true]) {
    await options.locator('#rate').selectOption(night?'1.25':'1');
    if (night) await options.locator('#voiceId').selectOption({ label:'云舟 2.0' });
    await expect(options.locator('#saveStatus')).toHaveText('已保存');
    extension.server.articleHtml = article(night);
    extension.server.hold = true;
    const reader = await extension.reader();
    await reader.page.setViewportSize(size);
    await reader.page.emulateMedia({ colorScheme: night ? 'dark' : 'light' });
    await reader.select(1);
    await reader.send({ type:'activate', mode:night?'selection':'auto' });
    await expect.poll(async()=> (await reader.toolbar())?.highlighted).toContain(night?'灯塔每隔十秒':'太阳刚刚');
    await expect.poll(async()=> (await reader.toolbar())?.play).toBe('暂停');
    await reader.page.screenshot({ path:folder+(night?'02-selection.png':'01-reading.png') });
    await reader.page.close();
  }
  await options.locator('#clearCredentials').click();
  await expect(options.locator('#saveStatus')).toContainText('已清除');
  await options.reload();
  await options.locator('main:not([inert])').waitFor();
  await expect(options.locator('#apiKey')).toHaveValue('');
  await options.screenshot({ path:folder+'03-settings.png' });
});

// 用原有声波标识与摊开的书页组成无文字宣传图，宽图两侧延伸同一幅图案。
test('生成两种商店宣传图', async ({ page }) => {
  for (const [width, height] of [[440, 280], [1400, 560]] as const) {
    await page.setViewportSize({ width, height });
    const w = width / height * 280;
    const bars = Array.from({ length: 55 }, (_, i) => {
      const x = (i - 27) * 13;
      const h = 6 + 68 * Math.pow(Math.sin(i * 9.1), 2) + 24 * Math.sin(i * 4.9);
      return `<rect x="${x-2.5}" y="${110-Math.abs(h)/2}" width="5" height="${Math.abs(h)}" rx="3" fill="#a9e5ff" opacity=".32"/>`;
    }).join('');
    const pages = `<path fill="#122b65" d="M0 184Q-55 144-128 158L-146 217Q-68 194-8 231Q0 236 8 231V188Z"/>
      <path fill="#9ebcf4" d="M0 180Q-55 144-128 153L-140 209Q-66 191 0 225Z"/>
      <path fill="#d2deff" d="M0 179Q-52 140-117 146L-131 202Q-66 187 0 225Z"/>
      <path fill="#fffdf4" d="M0 174Q-51 132-108 136L-121 194Q-62 183 0 225Z"/>
      <path d="M-89 151Q-58 153-22 174M-93 162Q-58 163-26 181M-96 174Q-71 173-49 181" fill="none" stroke-width="3.2" stroke="#a8bfde" stroke-linecap="round"/>`;
    const sparkle = '<path fill="#fff5b8" d="M0-12 Q1-1 11 0Q1 1 0 12Q-1 1-11 0Q-1-1 0-12Z"/>';
    await page.setContent(`<style>body{margin:0;overflow:hidden}svg{display:block}</style>
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${-w/2} 0 ${w} 280">
        <defs><linearGradient id="g" x2="0.3" y2="1"><stop stop-color="#182d76"/><stop offset="1" stop-color="#2867ce"/></linearGradient></defs>
        <rect x="-350" width="700" height="280" fill="url(#g)"/>
        <circle cy="102" r="176" fill="#90cfff" opacity=".08"/><circle cy="102" r="130" fill="#90cfff" opacity=".09"/>
        ${bars}
        <path d="M-360 203Q-182 122 0 215Q164 276 360 164V280H-360Z" fill="#204baf"/>
        <path d="M-360 190Q-143 315 55 224Q211 155 360 222V280H-360Z" fill="#1b3583"/>
        <circle cy="98" r="63" fill="#294fa9"/><circle cy="98" r="55" fill="#ff691f"/>
        ${[22,38,56,38,22].map((h,i)=>`<rect x="${(i-2)*13-4}" y="${98-h/2}" width="8" height="${h}" rx="2.5" fill="#fff"/>`).join('')}
        ${pages}<g transform="scale(-1 1)">${pages}</g>
        <path d="M72 195L76 221L85 213L96 218L90 192Z" fill="#ff732b"/>
        <g transform="translate(93 56)">${sparkle}</g><g transform="translate(-85 37) scale(.65)">${sparkle}</g>
        <g transform="translate(-153 155) scale(.8)">${sparkle}</g><g transform="translate(150 205) scale(.6)">${sparkle}</g>
      </svg>`);
    await page.screenshot({path:folder+'promo-'+width+'x'+height+'.png'});
  }
});
