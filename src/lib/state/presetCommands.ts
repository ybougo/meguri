/** WSL 側で標準のコマンド（claude・codex・copilot・opencode・agy）を探す（本物は src/lib/app/backends.ts でつなぐ） */
export type PresetCommandFinder = (distro: string | null, cwd: string) => Promise<string[]>;

/** 起動メニュー用の確認結果を、ディストリビューションと作業ディレクトリごとに使い回す */
export class PresetCommandCache {
  private results = new Map<string, { commands: string[] | null; at: number }>();
  private pending = new Map<string, Promise<string[] | null>>();
  private readonly find: PresetCommandFinder;

  constructor(find: PresetCommandFinder) {
    this.find = find;
  }

  private key(distro: string | null, cwd: string): string {
    return JSON.stringify([distro, cwd]);
  }

  known(distro: string | null, cwd: string): string[] | null | undefined {
    return this.results.get(this.key(distro, cwd))?.commands;
  }

  check(distro: string | null, cwd: string): Promise<string[] | null> {
    const key = this.key(distro, cwd);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const result = this.results.get(key);
    if (result?.commands && Date.now() - result.at < 30_000) return Promise.resolve(result.commands);

    const request = this.find(distro, cwd)
      .catch(() => null)
      .then((commands) => {
        this.results.set(key, { commands, at: Date.now() });
        this.pending.delete(key);
        return commands;
      });
    this.pending.set(key, request);
    return request;
  }
}
