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
