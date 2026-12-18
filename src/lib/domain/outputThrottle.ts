/** タイマーの操作（テストでは差し替える） */
export interface Timers {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * ターミナルの出力の知らせを間引く。出力が続いても知らせるのは interval に 1 回までにし、間引いた間に出力があれば
 * 間隔の終わりにもう一度知らせる。知らせには、受け取った時点の値（最後の出力の時刻と、見えていない間に出力があったか）
 * を渡す（知らせる時点の値を使うと、ほかのターミナルとの新しい順や、見ていた間の出力かが食い違うため）
 */
export class OutputThrottle {
  private emittedAt = Number.NEGATIVE_INFINITY;
  private lastAt = 0;
  private hidden = false;
  private timer: unknown = null;

  constructor(
    private readonly interval: number,
    private readonly emit: (at: number, hidden: boolean) => void,
    private readonly timers: Timers = realTimers,
  ) {}

  /** 出力を受け取った。visible はそのときに表に出ていたか */
  record(visible: boolean) {
    const now = this.timers.now();
    this.lastAt = now;
    this.hidden ||= !visible;
    if (now - this.emittedAt >= this.interval) {
      this.flush();
    } else if (this.timer === null) {
      this.timer = this.timers.set(() => this.flush(), this.interval - (now - this.emittedAt));
    }
  }

  /**
   * 表に出ているかが変わった。待っている知らせはすぐに出し、次の出力もすぐに知らせる（裏に回った直後の出力にも
   * 「新しい出力」の印が付くように）
   */
  reset() {
    if (this.timer !== null) this.flush();
    this.emittedAt = Number.NEGATIVE_INFINITY;
  }

  dispose() {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private flush() {
    this.dispose();
    this.emittedAt = this.timers.now();
    const hidden = this.hidden;
    this.hidden = false;
    this.emit(this.lastAt, hidden);
  }
}
