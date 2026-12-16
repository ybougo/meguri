/** 検索のバー（ターミナルの出力・ファイルの表示で共通）の条件と結果 */

/** 探す条件 */
export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** 探す語と条件（全文検索から開いたファイルで、探した語を強調するとき） */
export interface FindQuery extends FindOptions {
  text: string;
}

/** 見つかった数と、選んでいる一致（0 から。一致の上にいなければ -1） */
export interface FindResults {
  index: number;
  count: number;
  /** 数えるのをやめた（count より多い） */
  more: boolean;
}
