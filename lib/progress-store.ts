import { browser } from 'wxt/browser';
import type { ProgressUpdate, ReadingMark } from './progress.ts';
import { seal, unseal } from './protected-data.ts';

const KEY = 'readingProgress';
const LIMIT = 100;
type RecordEntry = { key: string; mark: ReadingMark };

// 由 background 串行处理，避免换页、读完或清空时被较早的写入覆盖。
let pending = Promise.resolve();

async function load(): Promise<RecordEntry[]> {
  const raw = (await browser.storage.local.get(KEY))[KEY];
  const value = raw && !Array.isArray(raw)
    ? await unseal<RecordEntry[]>(KEY, raw as Awaited<ReturnType<typeof seal>>)
    : raw;
  return Array.isArray(value) ? value.filter((item) => typeof item?.key === 'string' && item.mark) : [];
}

export async function readProgress(key: string): Promise<ReadingMark | undefined> {
  await pending;
  return (await load()).find((entry) => entry.key === key)?.mark;
}

export function saveProgress(update: ProgressUpdate): Promise<void> {
  const write = pending.then(async () => {
    const entries = (await load()).filter((entry) => entry.key !== update.key);
    if (update.mark) entries.unshift({ key: update.key, mark: update.mark });
    await browser.storage.local.set({ [KEY]: await seal(KEY, entries.slice(0, LIMIT)) });
  });
  pending = write.catch(() => {});
  return write;
}

export function migrateProgress(): Promise<void> {
  const write = pending.then(async () => {
    const raw = (await browser.storage.local.get(KEY))[KEY];
    if (Array.isArray(raw)) await browser.storage.local.set({ [KEY]: await seal(KEY, raw.slice(0, LIMIT)) });
  });
  pending = write.catch(() => {});
  return write;
}

export function clearProgress(): Promise<void> {
  const clear = pending.then(() => browser.storage.local.remove(KEY));
  pending = clear.catch(() => {});
  return clear;
}
