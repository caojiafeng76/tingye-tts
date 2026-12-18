/**
 * 增量解析一串首尾相接的 JSON 对象（火山 V3 HTTP Chunked 响应）。
 * 不依赖换行分隔：按大括号深度切分，并正确跳过字符串里的括号和转义。
 */
export class JsonObjectStream {
  private buf = '';
  private depth = 0;
  private inString = false;
  private escaped = false;
  private start = -1;
  private scanned = 0;

  get incomplete(): boolean {
    return this.depth > 0 || this.inString;
  }

  push(text: string): unknown[] {
    this.buf += text;
    const out: unknown[] = [];
    for (let i = this.scanned; i < this.buf.length; i++) {
      const c = this.buf[i];
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === '\\') this.escaped = true;
        else if (c === '"') this.inString = false;
        continue;
      }
      if (c === '"') this.inString = true;
      else if (c === '{') {
        if (this.depth === 0) this.start = i;
        this.depth++;
      } else if (c === '}' && this.depth > 0) {
        this.depth--;
        if (this.depth === 0) out.push(JSON.parse(this.buf.slice(this.start, i + 1)));
      }
    }
    if (this.depth === 0) {
      this.buf = '';
      this.scanned = 0;
    } else {
      this.buf = this.buf.slice(this.start);
      this.scanned = this.buf.length;
      this.start = 0;
    }
    return out;
  }
}
