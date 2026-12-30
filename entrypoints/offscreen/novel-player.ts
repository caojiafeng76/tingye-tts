import {
  findRole,
  partKey,
  split,
  type Current,
  type Label,
  type Novel,
  type Part,
} from '@/lib/novel/core.ts';
import { applyEdit, type ArchiveEdit, type PlayerEdit } from '@/lib/novel/edits.ts';
import { Scene } from '@/lib/novel/scene.ts';
import { voiceGender } from '@/lib/novel/evidence.ts';
import { rpc, type Response } from '@/lib/novel/rpc.ts';
import type { PlayerStatus } from '@/lib/messages.ts';
import { SentenceAudio } from './sentence-audio.ts';

interface Track {
  audio: SentenceAudio;
  ctrl: AbortController;
  part: Part;
}
interface Host {
  rate(): number;
  load(part: Part, signal: AbortSignal, audio: SentenceAudio): Promise<Blob>;
  forget(part: Part): void;
  report(index: number, status: PlayerStatus, error?: string): void;
}

/** 原句负责进度和跳转，片段负责播放。分析和合成各自最多一个在途请求。 */
export class NovelPlayer {
  private index = 0;
  private sub = 0;
  private paused = true;
  private closed = false;
  private readonly unavailable = new Set<string>();
  private lines = new Map<number, Part[]>();
  private marks = new Map<number, { labels: Label[]; notice?: string }>();
  private tracks = new Map<string, Track>();
  private pending?: Track;
  private request?: { id: string; started: number; pieces: number };
  private diagnostics: NonNullable<Current['diagnostics']> = [];
  private batchLimit = 6;
  private scene: Scene;
  private cache = new Map<string, Response>();
  private waited?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private releaseWait() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  // next 指向下一批首句。播放到上一批的首句 threshold 后才允许再分析一批。
  private next = 0;
  private threshold = 0;
  private first = true;
  private info?: string;
  private writes = Promise.resolve(true);
  private saved: Novel['book'];
  private status: PlayerStatus = 'loading';
  constructor(
    readonly novel: Novel,
    private texts: string[],
    private host: Host,
  ) {
    this.scene = new Scene(novel, texts, this.unavailable);
    this.saved = structuredClone(novel.book);
  }
  private get part() {
    return this.lines.get(this.index)?.[this.sub];
  }
  current(): Current {
    return {
      run: this.novel.run,
      bookName: this.novel.book.name,
      part: this.part,
      roles: this.scene.roles(this.part),
      relations: this.novel.book.relations,
      notice: this.info,
      diagnostics: this.diagnostics,
    };
  }
  private report(status: PlayerStatus, error?: string) {
    this.status = status;
    this.host.report(this.index, status, error);
  }
  private save() {
    if (!this.novel.page) return Promise.resolve(true);
    const snapshot = structuredClone(this.novel.book);
    this.writes = this.writes.then(async () => {
      snapshot.version = this.novel.book.version;
      const { book, error } = await rpc({ action: 'book', op: 'update', book: snapshot, base: this.saved });
      if (book) {
        this.novel.book.version = snapshot.version = book.version;
        this.saved = snapshot;
      }
      this.info = error;
      return !!book;
    });
    return this.writes;
  }
  private cancel() {
    this.releaseWait();
    if (this.request) {
      void rpc({ action: 'cancel', id: this.request.id });
      this.complete('分析已取消');
    }
  }
  private complete(result: string) {
    const { started, pieces } = this.request!;
    this.request = undefined;
    const elapsedMs = Math.round(performance.now() - started);
    this.diagnostics = [{ elapsedMs, pieces, result }, ...this.diagnostics.slice(0, 4)];
    // 首批天然较小，不用它的快速返回扩大下一批。缓存命中不参与测速。
    if (result === '分析超时') this.batchLimit = 2;
    else if (result === '成功') {
      if (elapsedMs >= 6000) this.batchLimit = Math.max(2, Math.floor(this.batchLimit / 2));
      else if (elapsedMs >= 3000) this.batchLimit = Math.max(2, this.batchLimit - 1);
      else if (!this.first && elapsedMs < 1500) this.batchLimit = Math.min(10, this.batchLimit + 1);
    }
  }
  private drop(t: Track) {
    if (this.pending === t) this.pending = undefined;
    t.ctrl.abort();
    t.audio.dispose();
    this.tracks.delete(t.part.id);
  }
  private clear() {
    this.cancel();
    for (const t of this.tracks.values()) this.drop(t);
  }
  dispose() {
    this.closed = true;
    this.clear();
  }
  seek(index: number, sub = 0) {
    this.clear();
    this.scene = new Scene(this.novel, this.texts, this.unavailable);
    this.lines.clear();
    this.marks.clear();
    this.closed = false;
    this.index = this.next = this.threshold = index;
    this.first = true;
    this.sub = sub;
    this.resume();
  }
  pause(reset = false) {
    this.paused = true;
    this.cancel();
    if (reset) this.clear();
    else {
      this.tracks.get(this.part?.id ?? '')?.audio.pause();
      if (this.pending && this.pending.part !== this.part) this.drop(this.pending);
    }
    this.report('paused');
  }
  resume() {
    this.paused = false;
    this.report('loading');
    this.tracks.get(this.part?.id ?? '')?.audio.play();
    this.pump();
  }
  setRate(rate: number) {
    for (const t of this.tracks.values()) t.audio.setRate(rate);
  }
  refresh() {
    this.cancel();
    this.cache.clear();
    this.batchLimit = 6;
    const scene = new Scene(this.novel, this.texts, this.unavailable);
    scene.reserve(this.lines.get(this.index) ?? [], this.scene);
    this.scene = scene;
    for (const t of this.tracks.values()) if (t.part !== this.part) this.drop(t);
    for (const i of this.lines.keys())
      if (i > this.index) {
        this.lines.delete(i);
        this.marks.delete(i);
      }
    this.next = this.index + (this.part ? 1 : 0);
    this.threshold = this.index;
    this.first = !this.part;
    this.pump();
  }
  private line(i: number, labels: Label[], notice?: string) {
    this.marks.set(i, { labels, notice });
    this.lines.set(i, this.scene.line(i, labels, notice));
  }
  private async analyze() {
    // 暂停时可能已经由旁白接读了几句，恢复时不重新请求已经锁定的句子。
    if (!this.request) this.next = Math.max(this.next, this.index + (this.part ? 1 : 0));
    if (this.request || this.next >= this.texts.length || this.index < this.threshold) return;
    const start = this.next;
    const { end, target, input } = this.scene.input(start, this.first, this.batchLimit);
    const id = crypto.randomUUID();
    this.request = { id, started: performance.now(), pieces: input.pieces.length };
    // 缓存只属于当前会话，配置变更会触发 refresh 丢弃旧结果。
    const key = JSON.stringify(input);
    const cached = this.cache.get(key);
    const res = await (cached ?? rpc({ action: 'analyze', id, batch: input }));
    if (this.request?.id !== id) return;
    this.releaseWait();
    if (!cached && res.labels && !res.error) {
      if (this.cache.size >= 16) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, res);
    }
    this.complete(cached ? '缓存命中' : (res.error ?? '成功'));
    this.first = false;
    this.next = end;
    this.threshold = start;
    if (this.scene.stage(res.facts ?? [], res.plot)) void this.save();
    let offset = 0;
    let notice = res.error;
    target.forEach((pieces, k) => {
      // 已经开始用旁白读的句子不再改声。
      if (start + k >= this.index && !this.lines.has(start + k)) {
        this.line(start + k, res.labels?.slice(offset, offset + pieces.length) ?? [], notice);
        if (notice === '分析超时') notice = '旁白接读';
      }
      offset += pieces.length;
    });
    this.pump();
  }
  /** 首播、跳读和连续播放共用同一规则。到点后只锁定当前句，后台请求仍可完成。 */
  private waitForLine() {
    const id = this.request?.id;
    if (!id || this.timer !== undefined) return;
    const fallback = () => {
      this.releaseWait();
      if (this.request?.id !== id || this.closed || this.paused || this.part) return;
      this.line(this.index, [], '分析中，旁白接读');
      this.pump();
    };
    const fixed = this.novel.book.fixes;
    const current = split(this.texts[this.index]!, this.index);
    const alreadyWaited = this.waited === id;
    this.waited = id;
    if (alreadyWaited || (Object.keys(fixed).length && current.every((_, i) => this.isFixed(i)))) {
      fallback();
      return;
    }
    this.timer = setTimeout(fallback, 1000);
  }
  private isFixed(i: number) {
    return !!this.novel.book.fixes[partKey(this.texts, this.novel.page, this.index, i)];
  }
  private pump() {
    if (this.closed || this.paused) return;
    void this.analyze();
    if (!this.part) {
      this.waitForLine();
      return;
    }
    if (this.pending) return;
    let i = this.index,
      n = this.sub;
    while (i <= this.index + 2 && i < this.texts.length && this.tracks.size < 3) {
      const line = this.lines.get(i);
      if (!line) return;
      const part = line[n++];
      if (!part) {
        i++;
        n = 0;
        continue;
      }
      if (this.tracks.has(part.id)) continue;
      if (this.unavailable.has(part.voice)) this.substitute(part);
      const ctrl = new AbortController();
      const audio = new SentenceAudio(this.host.rate(), {
        playing: () => {
          if (!this.paused && part === this.part) {
            if (this.scene.start(part)) void this.save();
            this.report('playing');
          }
        },
        ended: () => {
          if (part === this.part) this.advance();
        },
        error: (message) => this.fail(t, '播放失败：' + message),
      });
      const t: Track = { ctrl, audio, part };
      this.tracks.set(part.id, t);
      this.pending = t;
      if (part === this.part) audio.play();
      this.host
        .load(part, ctrl.signal, audio)
        .then((blob) => {
          if (ctrl.signal.aborted) return;
          this.pending = undefined;
          audio.finish(blob);
          this.pump();
        })
        .catch((e) => this.fail(t, e instanceof Error ? e.message : String(e)));
      return;
    }
  }
  private substitute(part: Part) {
    const roles = this.novel.book.roles;
    const narrator = roles[0]!;
    if (part.voice === narrator.voice) return false;
    this.unavailable.add(part.voice);
    const original = voiceGender(part.voice);
    const gender = original === '未知' ? part.gender : original;
    const alternate = gender === '男' ? roles[1] : gender === '女' ? roles[2] : undefined;
    const replacement = alternate && !this.unavailable.has(alternate.voice) &&
      voiceGender(alternate.voice) === gender ? alternate : narrator;
    part.voice = replacement.voice;
    part.notice = '音色不可用，暂用' + replacement.name + '，请更换音色';
    part.reason = '原音色不可用';
    return true;
  }
  private fail(t: Track, error: string) {
    if (t.ctrl.signal.aborted) return;
    this.host.forget(t.part);
    this.drop(t);
    if (/^(音色未授权|资源 ID 与音色不匹配)/.test(error) && this.substitute(t.part)) {
      this.pump();
      return;
    }
    if (t.part !== this.part) return;
    this.paused = true;
    this.clear();
    this.report('error', error);
  }
  private advance() {
    if (this.scene.finish(this.part!)) void this.save();
    this.drop(this.tracks.get(this.part!.id)!);
    this.sub++;
    if (!this.part) {
      if (this.index + 1 === this.texts.length) {
        this.sub--;
        this.paused = true;
        this.dispose();
        this.report('ended');
        return;
      }
      this.index++;
      this.sub = 0;
    }
    this.resume();
  }
  async edit(edit: PlayerEdit | ArchiveEdit, replay: boolean) {
    if (edit.type === 'plot') {
      applyEdit(this.novel.book, edit);
      // 清除旧的在途请求和预读结果。当前音频仍按原进度播放。
      this.refresh();
      if (!(await this.save())) throw Error('剧情记忆未保存，请重新打开档案核对');
      this.report(this.status);
      return { book: this.novel.book };
    }
    if (edit.type === 'rename') {
      applyEdit(this.novel.book, edit);
      if (!(await this.save())) throw Error('未能保存名称，请重新打开档案核对');
      this.report(this.status);
      return { book: this.novel.book };
    }
    const target = edit.type === 'fix' ? [...this.lines.values()].flat().find((p) => p.key === edit.key) : undefined;
    if (edit.type === 'fix' && !target) throw Error('原片段已失效，请重新打开');
    const invalidate = edit.type !== 'updateRole' || !!edit.aliases || !!edit.gender;
    if (edit.type === 'fix' && this.part && edit.name === this.part.role) this.scene.start(this.part);
    applyEdit(this.novel.book, edit);
    if (edit.type !== 'fix') this.unavailable.delete(findRole(this.novel.book, edit.name)!.voice);
    const playing = this.part;
    if (invalidate) this.cache.clear();
    const nextScene = new Scene(this.novel, this.texts, this.unavailable);
    nextScene.reserve(this.lines.get(this.index) ?? [], this.scene);
    if (!invalidate) nextScene.inherit(this.scene);
    this.scene = nextScene;
    for (const [i, { labels, notice }] of this.marks) {
      if (i < this.index || (invalidate && i > this.index)) continue;
      const previous = this.lines.get(i)!;
      this.line(i, labels, notice);
      const updated = this.lines.get(i)!;
      previous.forEach((p, k) => {
        const next = updated[k]!;
        const track = this.tracks.get(p.id);
        if (!track) return;
        if (p === playing) updated[k] = p;
        else if (next.voice !== p.voice || next.instruction !== p.instruction) this.drop(track);
        else {
          Object.assign(p, next);
          updated[k] = p;
        }
      });
    }
    const saved = this.save();
    if (replay && target) {
      const [index, sub] = target.id.split('.').map(Number);
      this.seek(index!, sub!);
    } else {
      if (invalidate) this.refresh();
      if (!this.closed && this.status !== 'error') this.report(this.status);
      this.pump();
    }
    if (!(await saved)) throw Error('已在本次生效，但未能保存，请重新打开');
    return { book: this.novel.book };
  }
}
