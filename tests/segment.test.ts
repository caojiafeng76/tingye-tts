// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { collectTextPieces, segmentPieces } from '../entrypoints/content/segment.ts';
import { extractPage, extractRange, findArticleElements } from '../entrypoints/content/extract.ts';

function sentencesOf(html: string) {
  document.body.innerHTML = html;
  return segmentPieces(collectTextPieces(document.body, () => true), 'zh');
}

const texts = (html: string) => sentencesOf(html).map((s) => s.text);

describe('segmentPieces', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('长引号在表情边界分割，保留跨行内标签、换行段落和高亮',()=>{
    const text='“'+'雨'.repeat(298)+'🌊'+'桥'.repeat(48)+'”';
    const sentences=sentencesOf('<p><b>'+text.slice(0,90)+'</b>'+text.slice(90)+'<br>门外有脚步声。</p>');
    expect(sentences.map(s=>s.text).join('')).toBe(text+'门外有脚步声。');
    expect(sentences.map(s=>s.paragraph)).toEqual([0,0,1]);
    for(const s of sentences){
      expect(s.range.toString()).toBe(s.text);
      expect(s.text).not.toMatch(/[\uD800-\uDBFF]$/);
    }
  });

  it('按中文句末标点断句', () => {
    expect(texts('<p>今天天气很好。我们去公园散步吧！你觉得怎么样？</p>')).toEqual([
      '今天天气很好。',
      '我们去公园散步吧！',
      '你觉得怎么样？',
    ]);
  });

  it('引号跟随句末标点留在同一句', () => {
    expect(texts('<p>他说：“你好呀，今天过得怎么样。”然后转身走了。</p>')).toEqual([
      '他说：“你好呀，今天过得怎么样。”',
      '然后转身走了。',
    ]);
  });

  it('中英混排', () => {
    expect(texts('<p>Chrome 扩展使用 Manifest V3 开发。It works well with WXT. 最后一句。</p>')).toEqual([
      'Chrome 扩展使用 Manifest V3 开发。',
      'It works well with WXT.',
      '最后一句。',
    ]);
  });

  it('句子不跨段落，跨行内元素拼接', () => {
    const s = sentencesOf('<p>第一段<b>加粗</b>的内容，<a href="#">链接</a>也在里面。</p><p>第二段内容在这里。</p>');
    expect(s.map((x) => x.text)).toEqual(['第一段加粗的内容，链接也在里面。', '第二段内容在这里。']);
    // Range 精确覆盖原文
    expect(s[0]!.range.toString()).toBe('第一段加粗的内容，链接也在里面。');
    expect(s[1]!.range.toString()).toBe('第二段内容在这里。');
  });

  it('保留行内标签之间和末尾独立的标点，朗读和高亮的句界一致', () => {
    const s = sentencesOf('<p><b>这是第一句话</b>。<em>这里是第二句话</em>！</p>');
    expect(s.map((x) => x.text)).toEqual(['这是第一句话。', '这里是第二句话！']);
    for (const sentence of s) expect(sentence.range.toString()).toBe(sentence.text);
  });

  it('保留英文单词之间的空格，紧邻的标签之间不凭空加空格', () => {
    expect(texts('<p><span>Hello</span> <em>world</em>!</p><p><b>read</b><i>ing</i></p>'))
      .toEqual(['Hello world!', 'reading']);
  });

  it('源码中的换行不会被当作断句', () => {
    expect(texts('<p>这是一个\n    被源码换行打断的\n    句子。</p>')).toEqual(['这是一个 被源码换行打断的 句子。']);
  });

  it('<br> 处断句', () => {
    expect(texts('<p>床前明月光<br>疑是地上霜<br>举头望明月<br>低头思故乡</p>')).toEqual([
      '床前明月光',
      '疑是地上霜',
      '举头望明月',
      '低头思故乡',
    ]);
  });

  it('过短的句子并入下一句', () => {
    expect(texts('<p>好。我知道这件事情了，谢谢你告诉我。</p>')).toEqual(['好。我知道这件事情了，谢谢你告诉我。']);
  });

  it('超长句子按逗号切开且每段不超过 300 字', () => {
    const clause = '这是一个用于测试超长句子切分逻辑的分句片段，';
    const s = texts(`<p>${clause.repeat(40)}结束。</p>`);
    expect(s.length).toBeGreaterThan(1);
    for (const t of s) expect(t.length).toBeLessThanOrEqual(300);
    expect(s.join('')).toBe(`${clause.repeat(40)}结束。`);
    // 切点落在逗号后
    expect(s[0]!.endsWith('，')).toBe(true);
  });

  it('忽略只有标点和空白的片段', () => {
    expect(texts('<p>……</p><p>   </p><p>正文。</p>')).toEqual(['正文。']);
  });

  it('pre 中的换行保留为断句', () => {
    expect(texts('<pre>第一行代码\n第二行代码</pre>')).toEqual(['第一行代码', '第二行代码']);
  });
});

describe('extractRange', () => {
  it('只读选区中的行内文字和标点', () => {
    document.body.innerHTML = '<p>之前<b>Hello</b> <i>world</i>！之后</p>';
    const p = document.querySelector('p')!;
    const range = document.createRange();
    range.setStartBefore(p.querySelector('b')!);
    range.setEnd(p.lastChild!, 1);
    const s = extractRange(document, range);
    expect(s.map((x) => x.text)).toEqual(['Hello world！']);
    expect(s[0]!.range.toString()).toBe(range.toString());
  });

  it('只读选区内的文字，Range 与选区边界对齐', () => {
    document.body.innerHTML = '<p id="a">前面的文字。选中的第一句。</p><p id="b">选中的第二句。后面的文字。</p>';
    const a = document.getElementById('a')!.firstChild as Text;
    const b = document.getElementById('b')!.firstChild as Text;
    const range = document.createRange();
    range.setStart(a, a.data.indexOf('选中'));
    range.setEnd(b, b.data.indexOf('后面'));
    const s = extractRange(document, range);
    expect(s.map((x) => x.text)).toEqual(['选中的第一句。', '选中的第二句。']);
    expect(s[0]!.range.toString()).toBe('选中的第一句。');
  });
});

describe('网页语言标签', () => {
  it.each(['zh_CN', '  en_US  ', 'invalid lang!', 'zh--CN'])('lang="%s" 时正文和选区都能分句', (lang) => {
    const doc = document.implementation.createHTMLDocument();
    doc.documentElement.lang = lang;
    doc.body.innerHTML = '<p>这是第一句话。这里是第二句话。</p>';
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('p')!);
    for (const sentences of [extractPage(doc), extractRange(doc, range)]) {
      expect(sentences.map((s) => s.text)).toEqual(['这是第一句话。', '这里是第二句话。']);
    }
  });
});

describe('extractPage', () => {
  const para = (n: number) =>
    `<p>这是正文第${n}段，内容足够长，用来让 Readability 识别为文章主体部分。这里再补充一些文字，让段落更像真实的新闻报道。</p>`;

  beforeEach(() => {
    document.title = '测试文章标题';
    document.body.innerHTML = `
      <nav><a href="/">首页</a><a href="/news">新闻</a><a href="/about">关于我们的导航链接</a></nav>
      <article>
        <h1>测试文章标题</h1>
        ${Array.from({ length: 8 }, (_, i) => para(i + 1)).join('')}
        <div class="share">分享到微博 分享到微信</div>
      </article>
      <footer>版权所有 © 2026 某某网站，保留所有权利。</footer>`;
  });

  it('Readability 结果映射回真实 DOM，不修改页面', () => {
    const before = document.body.innerHTML;
    const kept = findArticleElements(document);
    expect(kept).not.toBeNull();
    expect(document.body.innerHTML).toBe(before);
    for (const el of kept!) expect(document.contains(el)).toBe(true);
  });

  it('朗读正文和标题，跳过导航和页脚', () => {
    const s = extractPage(document).map((x) => x.text);
    expect(s[0]).toBe('测试文章标题');
    expect(s.some((t) => t.includes('正文第1段'))).toBe(true);
    expect(s.some((t) => t.includes('正文第8段'))).toBe(true);
    expect(s.some((t) => t.includes('导航链接'))).toBe(false);
    expect(s.some((t) => t.includes('版权所有'))).toBe(false);
  });
});
