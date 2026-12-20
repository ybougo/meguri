/** WSL のパスをつなぐ */
export function joinPath(dir: string, rel: string): string {
  return `${dir.replace(/\/+$/, "")}/${rel.replace(/^\/+/, "")}`;
}

/** dir の下なら dir からの相対パス、そうでなければそのまま */
export function relPath(dir: string, path: string): string {
  const base = dir.replace(/\/+$/, "") + "/";
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** パスを [名前, ディレクトリ] に分ける */
export function splitPath(path: string): [string, string] {
  const i = path.lastIndexOf("/");
  return i < 0 ? [path, ""] : [path.slice(i + 1), path.slice(0, i)];
}

/**
 * ディレクトリを読み直した後も、選んでいた行を残すか（木の形の一覧で使う）。選んでいた行がそのディレクトリの中にあり、
 * そこへ至る最初の名前（直下のファイル、または途中のフォルダ）が読み直した一覧にない、途中なのにフォルダでない
 * （同じ名前のファイルに置き換わった）、または読めなかった（entries が null）なら、見えない行なので null を返す
 */
export function keepPicked(
  picked: string | null,
  dir: string,
  entries: readonly { name: string; dir: boolean }[] | null,
): string | null {
  if (picked === null) return null;
  const base = dir.replace(/\/+$/, "");
  if (!picked.startsWith(`${base}/`)) return picked;
  if (entries === null) return null;
  const [first, ...rest] = picked.slice(base.length + 1).split("/");
  const entry = entries.find((e) => e.name === first);
  return entry && (rest.length === 0 || entry.dir) ? picked : null;
}

/**
 * 貼れなかった Windows のパスのドライブ（`G:\…` なら `G:`。大文字にして重ねない）。WSL が自動でマウントするのは
 * 固定のドライブだけで、Google ドライブなどの仮想のドライブは /mnt にないので、どのドライブかを知らせてマウントを促す
 */
export function driveLetters(paths: readonly string[]): string[] {
  const drives = paths.map((p) => /^([A-Za-z]):[\\/]/.exec(p)?.[1]?.toUpperCase()).filter((d) => d !== undefined);
  return [...new Set(drives)].map((d) => `${d}:`);
}
