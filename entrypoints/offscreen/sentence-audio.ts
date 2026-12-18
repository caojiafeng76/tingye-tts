type AudioChunk = Uint8Array<ArrayBuffer>;

interface Events {
  playing(): void;
  ended(): void;
  error(message: string): void;
}

/** 每句独立装载。轮到尚未合成完的句子时才启用 MediaSource。 */
export class SentenceAudio {
  private audio?: HTMLAudioElement;
  private source?: MediaSource;
  private buffer?: SourceBuffer;
  private chunks: AudioChunk[] = [];
  private blob?: Blob;
  private streamFailed = false;
  private position = 0;
  private requested = false;
  private attempt = 0;
  private disposed = false;

  constructor(private rate: number, private events: Events) {}

  setRate(rate: number): void {
    this.rate = rate;
    if (this.audio) this.audio.defaultPlaybackRate = this.audio.playbackRate = rate;
  }

  play(): void {
    this.requested = true;
    if (this.audio) this.start(this.audio);
    else this.pump();
  }

  pause(): void {
    this.requested = false;
    this.attempt++;
    this.audio?.pause();
  }

  append(bytes: AudioChunk): void {
    if (this.disposed || this.streamFailed) return;
    this.chunks.push(bytes);
    this.pump();
  }

  finish(blob: Blob): void {
    if (this.disposed) return;
    this.blob = blob;
    if (this.source) this.pump();
    else {
      this.chunks = [];
      this.attach(blob);
    }
  }

  private pump(): void {
    if (this.disposed || this.streamFailed) return;
    try {
      if (!this.source) {
        if (!this.requested || !this.chunks.length) return;
        if (!globalThis.MediaSource?.isTypeSupported('audio/mpeg')) {
          this.fallback();
          return;
        }
        const source = this.source = new MediaSource();
        source.addEventListener('sourceopen', () => this.pump(), { once: true });
        this.attach(source);
      }
      if (this.source.readyState !== 'open') return;
      if (!this.buffer) {
        this.buffer = this.source.addSourceBuffer('audio/mpeg');
        this.buffer.addEventListener('updateend', () => this.pump());
        this.buffer.addEventListener('error', () => this.fallback());
      }
      // SourceBuffer 只允许上一次 append 完成后再写入。
      if (this.buffer.updating) return;
      const chunk = this.chunks.shift();
      if (chunk) this.buffer.appendBuffer(chunk);
      else if (this.blob) this.source.endOfStream();
    } catch {
      this.fallback();
    }
  }

  private attach(media: MediaSource | Blob): void {
    const audio = this.audio = new Audio();
    audio.preload = 'auto';
    audio.addEventListener('ended', () => {
      if (this.audio === audio && this.requested) this.events.ended();
    });
    audio.addEventListener('error', () => {
      if (this.audio !== audio) return;
      if (this.source) this.fallback();
      else this.events.error(audio.error?.message || '音频解码失败');
    });
    audio.src = URL.createObjectURL(media);
    this.setRate(this.rate);
    if (this.position > 0) audio.currentTime = this.position;
    if (this.requested) this.start(audio);
  }

  private start(audio: HTMLAudioElement): void {
    const attempt = ++this.attempt;
    audio.play().then(
      () => {
        if (attempt === this.attempt) this.events.playing();
      },
      (e) => {
        if (attempt !== this.attempt) return;
        if (this.source) this.fallback();
        else this.events.error(e instanceof Error ? e.message : String(e));
      },
    );
  }

  /** 流式解码不可用时，复用同一次请求的完整 MP3，尽量从已播位置继续。 */
  private fallback(): void {
    if (this.disposed || this.streamFailed) return;
    this.streamFailed = true;
    this.position = this.audio?.currentTime ?? 0;
    this.release();
    if (this.blob) this.attach(this.blob);
  }

  private release(): void {
    this.attempt++;
    this.chunks = [];
    this.source = undefined;
    this.buffer = undefined;
    const audio = this.audio;
    this.audio = undefined;
    if (!audio) return;
    audio.pause();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');
    audio.load();
  }

  dispose(): void {
    this.disposed = true;
    this.release();
    this.blob = undefined;
  }
}
