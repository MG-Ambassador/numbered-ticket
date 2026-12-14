// 来場者・スタッフの画面で出す時刻は、端末のタイムゾーンではなく JST（会場は東京）にそろえる。
// 端末が海外の設定でも、会場の時計・管理画面（admin/time.ts）と同じ時刻を見せるため。
const JST_OFFSET_MS = 9 * 3600_000;

/** `9:05`（JST、時は0埋めなし） */
export function clockJst(ms: number): string {
  const d = new Date(ms + JST_OFFSET_MS);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
