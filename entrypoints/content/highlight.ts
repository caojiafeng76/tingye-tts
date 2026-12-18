/** 高亮名，样式由 background 用 insertCSS 注入：::highlight(tingye-tts-sentence) */
const NAME = 'tingye-tts-sentence';
/** 用户手动滚动后这段时间内不自动跟随 */
const USER_SCROLL_GRACE = 2500;

let lastUserScroll = 0;
const markUserScroll = () => {
  lastUserScroll = Date.now();
};

export function startScrollTracking(): void {
  addEventListener('wheel', markUserScroll, { passive: true });
  addEventListener('touchmove', markUserScroll, { passive: true });
}

export function stopScrollTracking(): void {
  removeEventListener('wheel', markUserScroll);
  removeEventListener('touchmove', markUserScroll);
}

export function highlight(range: Range | null, follow = true): void {
  if (!range) {
    CSS.highlights.delete(NAME);
    return;
  }
  CSS.highlights.set(NAME, new Highlight(range));
  if (follow && Date.now() - lastUserScroll > USER_SCROLL_GRACE) scrollIntoViewIfNeeded(range);
}

function scrollIntoViewIfNeeded(range: Range): void {
  const rect = range.getBoundingClientRect();
  if (rect.height === 0) return;
  const top = 80; // 给顶部工具栏留出位置
  const bottom = innerHeight - 60;
  if (rect.top >= top && rect.bottom <= bottom) return;
  const el = range.startContainer.parentElement;
  const scroller = document.scrollingElement;
  // 页面本身可滚动时按句子位置滚到视口上三分之一处；否则交给 scrollIntoView 处理内部滚动容器
  if (scroller && scroller.scrollHeight > innerHeight + 10 && isWindowScrolled(el)) {
    scrollBy({ top: rect.top - innerHeight / 3, behavior: 'smooth' });
  } else {
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

/** 元素是否只受窗口滚动影响（祖先中没有自身可滚动的容器） */
function isWindowScrolled(el: Element | null): boolean {
  for (let p = el?.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 10) {
      const oy = getComputedStyle(p).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return false;
    }
  }
  return true;
}
