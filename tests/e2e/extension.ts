import { once } from 'node:events';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { chromium, test as base, type Page, type Worker } from '@playwright/test';
import type { WxtBrowser } from 'wxt/browser';
import type { ToContent } from '../../lib/messages.ts';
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
  hold = false;
  fault?: 'truncated' | 'invalid-audio';
  readonly calls: { text: string; response: ServerResponse }[] = [];
  readonly http = createServer((req, res) => {
    if (req.url === '/article') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      // 正文从工具栏下方开始，避免第一句落在视口顶部的保留区域。
      res.end(this.articleHtml ?? '<!doctype html><html lang="zh"><main style="padding-top:80px">'
        + this.article.map((s) => '<p>' + s + '</p>').join('') + '</main></html>');
      return;
    }
    if (req.url !== '/speech' || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8').on('data', (part) => { body += part; });
    req.on('end', () => {
      this.calls.push({ text: JSON.parse(body).req_params.text, response: res });
      if (req.headers['x-api-key'] !== 'offline-test') {
        res.writeHead(401).end('unauthorized');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (this.fault === 'invalid-audio') {
        res.end(JSON.stringify({ code: 0, data: 'YWJj' }) + done);
        return;
      }
      res.write(JSON.stringify({ code: 0, data }));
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
    this.calls[index]!.response.end(done);
  }
}

// 仅改测试副本。去掉线上站点权限，将合成请求送到本机可控的 HTTP 流。
async function prepareExtension(path: string, origin: string) {
  await cp('.output/chrome-mv3', path, { recursive: true });
  const manifestPath = join(path, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  let found = false;
  for (const file of await readdir(path, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const src = await readFile(join(path, file), 'utf8');
    if (!src.includes(VOLC_TTS_URL)) continue;
    await writeFile(join(path, file), src.replaceAll(VOLC_TTS_URL, origin + '/speech'));
    found = true;
  }
  if (!found) throw new Error('未找到语音接口地址，拒绝启动联网测试');
}

class ReaderPage {
  constructor(readonly page: Page, private worker: Worker, private tabId: number) {}

  async inject() {
    await this.worker.evaluate(async ({ tabId, css }) => {
      await chrome.scripting.insertCSS({ target: { tabId }, css });
      await chrome.scripting.executeScript({ target: { tabId }, files: ['/content-scripts/content.js'] });
    }, { tabId: this.tabId, css: HIGHLIGHT_CSS });
  }

  async send(message: ToContent) {
    await this.worker.evaluate(async ({ tabId, message }) => {
      await chrome.tabs.sendMessage(tabId, message);
    }, { tabId: this.tabId, message });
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

  async select(index: number) {
    await this.page.locator('main p').nth(index).evaluate((p) => {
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
  reader(): Promise<ReaderPage>;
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
      const context = await chromium.launchPersistentContext('', {
        channel: 'chromium',
        headless: true,
        args: [
          '--disable-extensions-except=' + path, '--load-extension=' + path, '--mute-audio',
          '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP openspeech.bytedance.com ~NOTFOUND',
        ],
      });
      try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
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
          async reader() {
            const page = await context.newPage();
            await page.goto(server.origin + '/article');
            await page.bringToFront();
            const id = await worker.evaluate(async () => {
              const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
              return tab!.id!;
            });
            const reader = new ReaderPage(page, worker, id);
            await reader.inject();
            return reader;
          },
          progress: () => worker.evaluate(async () => {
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
            const json = await crypto.subtle.decrypt({
              name: 'AES-GCM', iv: bytes(iv), additionalData: new TextEncoder().encode('readingProgress'),
            }, key, bytes(data));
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
