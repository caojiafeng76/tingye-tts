import type { Novel, Current } from './novel/core.ts';
import type { ArchiveEdit, PlayerEdit } from './novel/edits.ts';
import type { Request } from './novel/rpc.ts';
import type { Settings } from './settings.ts';
import type { ProgressUpdate } from './progress.ts';

export type ReadMode = 'auto' | 'page' | 'selection';

export type PlayerStatus = 'loading' | 'playing' | 'paused' | 'ended' | 'stopped' | 'error';

export interface PlayerState {
  novel?: Current;
  status: PlayerStatus;
  index: number;
  error?: string;
}

export type ControlAction = 'pause' | 'resume' | 'stop';
export type PlaybackShortcut = 'toggle-playback' | 'previous-sentence' | 'next-sentence';

/** content / options → background */
export type ToBackground =
  | { to: 'bg'; type: 'novel'; req: Request }
  | { to: 'bg'; type: 'start'; novel?: Novel; texts: string[]; index: number; progress?: 'resume' | 'track' }
  | { to: 'bg'; type: 'control'; action: ControlAction }
  | { to: 'bg'; type: 'seek'; index: number }
  | { to: 'bg'; type: 'openOptions' }
  | { to: 'bg'; type: 'saveOptions'; settings: Partial<Settings> }
  | { to: 'bg'; type: 'clearProgress' }
  | { to: 'bg'; type: 'preview'; voiceId?: string; text: string; previewId?: string }
  | { to: 'bg'; type: 'stopPreview'; previewId: string }
  /** offscreen → background，转发给对应 tab */
  | { to: 'bg'; type: 'playerState'; tabId: number; state: PlayerState; progress?: ProgressUpdate };

/** background → offscreen */
export type ToOffscreen =
  | { to: 'offscreen'; type: 'analysisChanged' }
  | { to: 'offscreen'; type: 'bookClosed'; id: string }
  | { to: 'offscreen'; type: 'archive'; id: string; edit: ArchiveEdit }
  | { to: 'offscreen'; type: 'edit'; tabId: number; run: string; edit: PlayerEdit; replay: boolean }
  | {
      to: 'offscreen';
      type: 'load';
      novel?: Novel;
      tabId: number;
      texts: string[];
      index: number;
      config: Settings;
      progressKey?: string;
    }
  | { to: 'offscreen'; type: 'control'; tabId: number; action: ControlAction }
  | { to: 'offscreen'; type: 'seek'; tabId: number; index: number }
  | { to: 'offscreen'; type: 'config'; config: Settings }
  | { to: 'offscreen'; type: 'tabGone'; tabId: number }
  | { to: 'offscreen'; type: 'preview'; config: Settings; text: string; previewId?: string }
  | { to: 'offscreen'; type: 'stopPreview'; previewId: string };

export type PreviewEnded = { to: 'options'; type: 'previewEnded'; previewId: string };

/** background → content */
export type ToContent =
  | { type: 'ping' }
  | { type: 'activate'; mode: ReadMode }
  | { type: 'shortcut'; action: PlaybackShortcut }
  | { type: 'playerState'; state: PlayerState };

export type Reply = { ok: true } | { ok: false; error: string };
