/**
 * 一覧で複数の項目を選ぶ（エクスプローラーと同じ操作）。クリックはその 1 つだけ、Ctrl+クリックは足す・外す、
 * Shift+クリックは起点からの範囲（Ctrl も押していれば今の選択に足す）、Ctrl+A はすべて。
 * 項目はキー（パスなど）で指し、order は一覧に出している順
 */

export interface ListSelection {
  /** 選んでいる項目（一覧の順） */
  keys: string[];
  /** Shift+クリックの範囲の起点。なければ null */
  anchor: string | null;
}

export const NO_SELECTION: ListSelection = { keys: [], anchor: null };

export function clickSelect(
  order: readonly string[],
  sel: ListSelection,
  key: string,
  mods: { shift: boolean; ctrl: boolean },
): ListSelection {
  if (mods.shift) {
    const anchor = sel.anchor !== null && order.includes(sel.anchor) ? sel.anchor : key;
    const [a, b] = [order.indexOf(anchor), order.indexOf(key)].sort((x, y) => x - y);
    const range = new Set(order.slice(a, b + 1));
    const base = mods.ctrl ? new Set(sel.keys) : new Set<string>();
    return { keys: order.filter((k) => range.has(k) || base.has(k)), anchor };
  }
  if (mods.ctrl) {
    const keys = sel.keys.includes(key) ? sel.keys.filter((k) => k !== key) : [...sel.keys, key];
    return { keys: order.filter((k) => keys.includes(k)), anchor: key };
  }
  return { keys: [key], anchor: key };
}

export function selectAll(order: readonly string[], sel: ListSelection): ListSelection {
  return {
    keys: [...order],
    anchor: sel.anchor !== null && order.includes(sel.anchor) ? sel.anchor : (order[0] ?? null),
  };
}

/** 一覧から消えた項目を外す（一覧を取り直したとき） */
export function pruneSelection(order: readonly string[], sel: ListSelection): ListSelection {
  const keys = order.filter((k) => sel.keys.includes(k));
  const anchor = sel.anchor !== null && order.includes(sel.anchor) ? sel.anchor : null;
  return keys.length === sel.keys.length && anchor === sel.anchor ? sel : { keys, anchor };
}
