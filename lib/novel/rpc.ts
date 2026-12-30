import { browser } from 'wxt/browser';
import type { Account } from './api.ts';
import type { Book, Batch, Label, Fact } from './core.ts';
import type { ArchiveEdit, PlayerEdit } from './edits.ts';
import type { PlotFact } from './plot.ts';

export type Request =
  | { action: 'identify'; directory?: string; title?: string }
  | { action: 'bind'; keys: string[]; previous?: string; target: string; create?: Book; enabled: boolean; expectedDefault?: string | null }
  | { action: 'defaultBook'; id: string | null; previous: string | null }
  | { action: 'save'; account: Account; clear: boolean }
  | { action: 'lookup'; keys: string[]; list?: boolean }
  | { action: 'book'; op: 'create' | 'update' | 'delete'; book: Book; base?: Book }
  | { action: 'archive'; id: string; edit: ArchiveEdit }
  | { action: 'edit'; run: string; edit: PlayerEdit; replay: boolean }
  | { action: 'analyze'; id: string; batch: Batch }
  | { action: 'cancel'; id: string };

export interface Response {
  conflict?: boolean;
  keys?: string[];
  book?: Book;
  list?: Book[];
  choices?: Pick<Book, 'id' | 'name'>[];
  defaultId?: string | null;
  labels?: Label[];
  facts?: Fact[];
  plot?: PlotFact[];
  error?: string;
}
export function rpc(req: Request): Promise<Response> {
  return browser.runtime.sendMessage({ to: 'bg', type: 'novel', req }).then(
    (value) => value ?? { error: '扩展未响应' },
    () => ({ error: '无法连接后台' }),
  );
}
