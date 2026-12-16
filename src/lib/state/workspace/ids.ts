let nextId = 1;

/** リポジトリ・区画・ターミナル・タブに付ける ID（どれとも重ならない） */
export function newId(): number {
  return nextId++;
}
