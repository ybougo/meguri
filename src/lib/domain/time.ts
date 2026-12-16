import { tr } from "$lib/i18n/i18n.svelte";
/** コミット日時などを「3分前」「昨日」のように出す */
export function relativeTime(unixSec: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor(nowMs / 1000 - unixSec));
  if (sec < 60) return tr("たった今");
  if (sec < 3600) return tr("{0}分前", Math.floor(sec / 60));
  if (sec < 86_400) return tr("{0}時間前", Math.floor(sec / 3600));
  const days = Math.floor(sec / 86_400);
  if (days === 1) return tr("昨日");
  if (days < 30) return tr("{0}日前", days);
  const d = new Date(unixSec * 1000);
  const ymd = `${d.getMonth() + 1}/${d.getDate()}`;
  return days < 365 ? ymd : `${d.getFullYear()}/${ymd}`;
}
