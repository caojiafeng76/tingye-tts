import { once } from 'node:events';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { chromium, test as base, type Page, type Worker } from '@playwright/test';
import type { WxtBrowser } from 'wxt/browser';
import type { ToContent } from '../../lib/messages.ts';
import { services } from '../../lib/novel/api.ts';
import type { Batch, Fact } from '../../lib/novel/core.ts';
import { VOLC_TTS_URL } from '../../lib/tts/volc.ts';
import { HIGHLIGHT_CSS } from '../../lib/highlight-style.ts';

declare const chrome: WxtBrowser;

// MPEG-2 Layer III，24 kHz，64 kbps，单声道。空的旁信息和采样数据生成静音帧。
const frame = Buffer.alloc(192);
frame.set([0xff, 0xf3, 0x84, 0xc4]);
const data = Buffer.concat(Array(80).fill(frame)).toString('base64');
const done = JSON.stringify({ code: 20000000 });

class SpeechServer {
  article = ['第一句话在这里。', '接着朗读第二句。', '最后朗读第三句。'];
  articleHtml?: string;
  /** 延长指定台词的静音帧，留出操作时间，同时允许后续片段正常预取。 */
  longLine?: string;
  hold = false;
  fault?: 'truncated' | 'invalid-audio';
  readonly analyses: { path: string; auth?: string; batch: Batch; response: ServerResponse }[] = [];
  facts?: (batch: Batch) => (Omit<Fact, 'type'> & { type: string })[];
  labels?: (batch: Batch) => unknown[];
  aiFault?: 'invalid' | 'hang' | 'auth';
  readonly calls: {
    text: string;
    speaker: string;
    instructions?: string[];
    response: ServerResponse;
  }[] = [];
  readonly http = createServer((req, res) => {
    if (req.url === '/article' || req.url?.startsWith('/book/')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      // 正文从工具栏下方开始，避免第一句落在视口顶部的保留区域。
      res.end(
        this.articleHtml ??
          '<!doctype html><html lang="zh"><main style="padding-top:80px">' +
            this.article.map((s) => '<p>' + s + '</p>').join('') +
            '</main></html>',
      );
      return;
    }
    if (req.url === '/openai' || req.url === '/deepseek') {
      const path = req.url;
      let body = '';
      req.setEncoding('utf8').on('data', (part) => (body += part));
      req.on('end', () => {
        const json = JSON.parse(body);
        const batch: Batch = JSON.parse(json.input ?? json.messages[1].content);
        this.analyses.push({ path, auth: req.headers.authorization, batch, response: res });
        if (this.aiFault === 'hang') return;
        if (this.aiFault === 'auth') {
          res.writeHead(401).end();
          return;
        }
        const content =
          this.aiFault === 'invalid'
            ? ' '
            : JSON.stringify({
                facts: this.facts?.(batch) ?? [],
                labels: this.labels?.(batch) ?? batch.pieces.map((p) =>
                  p.text.startsWith('“')
                    ? {
                        id: p.id,
                        tone: '轻声',
                        g: '女',
                        m: true,
                        l: '',
                        s: 0,
                        e: batch.pieces.find((item) => /林雪|小雪/.test(item.text))?.id ?? p.id,
                        b: '明示',
                        n: '林雪',
                      }
                    : { id: p.id, tone: '轻声' },
                ),
              });
        res.end(
          JSON.stringify(
            path === '/openai'
              ? {
                  status: 'completed',
                  output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }],
                }
              : { choices: [{ finish_reason: 'stop', message: { content } }] },
          ),
        );
      });
      return;
    }
    if (req.url !== '/speech' || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8').on('data', (part) => {
      body += part;
    });
    req.on('end', () => {
      const payload = JSON.parse(body);
      const params = payload.req_params;
      this.calls.push({
        text: params.text,
        speaker: params.speaker,
        instructions: params.additions && JSON.parse(params.additions).context_texts,
        response: res,
      });
      if (req.headers['x-api-key'] !== 'offline-test') {
        res.writeHead(401).end('unauthorized');
        return;
      }
      if (!['seed-tts-2.0', 'seed-tts-1.0'].includes(String(req.headers['x-api-resource-id'])) ||
          params.audio_params?.format !== 'mp3') {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (this.fault === 'invalid-audio') {
        res.end(JSON.stringify({ code: 0, data: 'YWJj' }) + done);
        return;
      }
      res.write(JSON.stringify({ code: 0, data: params.text === this.longLine ? data.repeat(16) : data }));
      if (this.fault === 'truncated') {
        res.end('{"code":0,"data":"');
        return;
      }
      if (!this.hold) res.end(done);
    });
  });

  get origin() {
    const address = this.http.address();
    if (!address || typeof address === 'string') throw new Error('测试服务未启动');
    return 'http://127.0.0.1:' + address.port;
  }

  finish(index: number) {
    const call = this.calls[index]!;
    call.response.end(done);
  }
}

// 仅改测试副本。去掉线上站点权限，将合成请求送到本机可控的 HTTP 流。
async function prepareExtension(path: string, origin: string) {
  await cp('.output/chrome-mv3', path, { recursive: true });
  const manifestPath = join(path, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, JSON.stringify(manifest));
  const endpoints = new Map([
    [VOLC_TTS_URL, '/speech'],
    [services.openai.url, '/openai'],
    [services.deepseek.url, '/deepseek'],
  ]);
  const found = new Set<string>();
  for (const file of await readdir(path, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const src = await readFile(join(path, file), 'utf8');
    let patched = src;
    for (const [url, local] of endpoints)
      if (patched.includes(url)) {
        found.add(url);
        patched = patched.replaceAll(url, origin + local);
      }
    if (patched !== src) await writeFile(join(path, file), patched);
  }
  if (found.size !== endpoints.size) throw new Error('未隔离全部接口地址，拒绝启动联网测试');
}

class ReaderPage {
  constructor(
    readonly page: Page,
    private worker: Worker,
    private tabId: number,
  ) {}

  async inject() {
    await this.worker.evaluate(
      async ({ tabId, css }) => {
        await chrome.scripting.insertCSS({ target: { tabId }, css });
        await chrome.scripting.executeScript({ target: { tabId }, files: ['/content-scripts/content.js'] });
      },
      { tabId: this.tabId, css: HIGHLIGHT_CSS },
    );
  }

  async send(message: ToContent) {
    await this.worker.evaluate(
      async ({ tabId, message }) => {
        await chrome.tabs.sendMessage(tabId, message);
      },
      { tabId: this.tabId, message },
    );
  }

  async toolbar() {
    return this.worker.evaluate(async (tabId) => {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const host = document.querySelector<HTMLElement>('tingye-tts-toolbar');
          const root = host && chrome.dom.openOrClosedShadowRoot(host);
          if (!root) return null;
          return {
            highlighted: CSS.highlights.get('tingye-tts-sentence')?.values().next().value?.toString(),
            play: root.querySelector('button.play')?.getAttribute('aria-label'),
            message: root.querySelector('.msg')?.textContent,
            progress: root.querySelector('.progress')?.textContent,
          };
        },
      });
      return result?.result;
    }, this.tabId);
  }

  async control(selector: string, action: 'click' | 'read' | 'input' | 'escape' = 'click', value = '') {
    return this.worker.evaluate(
      async (args) => {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: args.tabId },
          args: [args],
          func: ({ selector, action, value }) => {
            const host = document.querySelector<HTMLElement>('tingye-tts-toolbar');
            const el = host && chrome.dom.openOrClosedShadowRoot(host)?.querySelector<HTMLInputElement>(selector);
            if (!el) return null;
            if (action === 'click') el.click();
            if (action === 'escape') el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
            if (action === 'input') {
              el.value = value;
              el.dispatchEvent(new Event('change'));
            }
            return {
              disabled: el.disabled,
              hidden: el.hidden,
              text: el.textContent,
              value: el.value,
              visible: el.getBoundingClientRect().width > 0,
            };
          },
        });
        return result?.result;
      },
      { selector, action, value, tabId: this.tabId },
    );
  }

  async select(index: number) {
    await this.page
      .locator('main p')
      .nth(index)
      .evaluate((p) => {
        const range = document.createRange();
        range.selectNodeContents(p);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
  }
}

interface Extension {
  server: SpeechServer;
  options(): Promise<Page>;
  reader(path?: string, host?: '127.0.0.1' | 'localhost'): Promise<ReaderPage>;
  restart(): Promise<void>;
  progress(): Promise<number | null>;
}

export const test = base.extend<{ extension: Extension }>({
  extension: async ({}, use, info) => {
    const server = new SpeechServer();
    server.http.listen(0, '127.0.0.1');
    await once(server.http, 'listening');
    const path = info.outputPath('extension');
    try {
      await prepareExtension(path, server.origin);
      const launch = () =>
        chromium.launchPersistentContext(info.outputPath('profile'), {
          channel: 'chromium',
          headless: true,
          args: [
            '--disable-extensions-except=' + path,
            '--load-extension=' + path,
            '--mute-audio',
            '--autoplay-policy=no-user-gesture-required',
            '--host-resolver-rules=MAP openspeech.bytedance.com ~NOTFOUND, MAP api.openai.com ~NOTFOUND, MAP api.deepseek.com ~NOTFOUND',
          ],
        });
      let context = await launch();
      try {
        let worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
        const setup = await context.newPage();
        await setup.goto(new URL('/options.html', worker.url()).href);
        await setup.locator('main:not([inert])').waitFor();
        await setup.locator('#apiKey').fill('offline-test');
        await setup.locator('#rate').selectOption('2');
        await setup.locator('#cloudAllowed').check();
        await setup.getByText('已允许云端朗读', { exact: true }).waitFor();
        await setup.close();
        const encrypted = await worker.evaluate(async () => {
          const { apiKey } = await chrome.storage.local.get('apiKey');
          return !!apiKey && typeof apiKey === 'object' && !JSON.stringify(apiKey).includes('offline-test');
        });
        if (!encrypted) throw new Error('测试凭证未加密');
        await use({
          server,
          async options() {
            const page = await context.newPage();
            await page.goto(new URL('/options.html', worker.url()).href);
            return page;
          },
          async restart() {
            await context.close();
            context = await launch();
            worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
          },
          async reader(path = '/article', host = '127.0.0.1') {
            const page = await context.newPage();
            const url = new URL(server.origin + path);
            url.hostname = host;
            await page.goto(url.href);
            await page.bringToFront();
            const id = await worker.evaluate(async () => {
              const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
              return tab!.id!;
            });
            const reader = new ReaderPage(page, worker, id);
            await reader.inject();
            return reader;
          },
          progress: () =>
            worker.evaluate(async () => {
              const { readingProgress } = await chrome.storage.local.get('readingProgress');
              if (!readingProgress) return null;
              // 仅在临时测试副本的扩展上下文中验证真实持久化断点。
              const key = await new Promise<CryptoKey>((resolve, reject) => {
                const db = indexedDB.open('tingye');
                db.onerror = () => reject(db.error);
                db.onsuccess = () => {
                  const read = db.result.transaction('keys').objectStore('keys').get('local');
                  read.onsuccess = () => resolve(read.result);
                  read.onerror = () => reject(read.error);
                  db.result.close();
                };
              });
              const { iv, data } = readingProgress as { iv: string; data: string };
              const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
              const json = await crypto.subtle.decrypt(
                {
                  name: 'AES-GCM',
                  iv: bytes(iv),
                  additionalData: new TextEncoder().encode('readingProgress'),
                },
                key,
                bytes(data),
              );
              return JSON.parse(new TextDecoder().decode(json))[0]?.mark.index ?? null;
            }),
        });
      } finally {
        await context.close();
      }
    } finally {
      server.http.close();
      server.http.closeAllConnections();
    }
  },
});
