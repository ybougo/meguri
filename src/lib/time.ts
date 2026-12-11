/** コミット日時などを「3分前」「昨日」のように出す */
export function relativeTime(unixSec: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor(nowMs / 1000 - unixSec));
  if (sec < 60) return "たった今";
  if (sec < 3600) return `${Math.floor(sec / 60)}分前`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)}時間前`;
  const days = Math.floor(sec / 86_400);
  if (days === 1) return "昨日";
  if (days < 30) return `${days}日前`;
  const d = new Date(unixSec * 1000);
  const ymd = `${d.getMonth() + 1}/${d.getDate()}`;
  return days < 365 ? ymd : `${d.getFullYear()}/${ymd}`;
}
