import { call } from "./invoke";
import type { StartupTimes } from "./commands";

/** 起動の段階ごとの時刻を覚え、そろったらログに書いてもらう */
export class StartupTimer {
  private readonly times: StartupTimes = { mounted: null, settings: null, defaults: null, shown: null, statuses: null };

  /** 段階が終わった（時刻は画面のページを読み込み始めてからのミリ秒） */
  mark(step: keyof StartupTimes) {
    this.times[step] = Math.round(performance.now());
  }

  /** ログに書く（書けなくても起動は続ける） */
  report() {
    void call("log_startup", { times: this.times, now: Math.round(performance.now()) }).catch(() => {});
  }
}
