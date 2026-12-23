// 画面（P3）の表示用の計算。関数に依存しないのでテストしやすいように shared に置く。
import type { BoardSlot } from './model.js';

/** 呼び出してから相談を始めるまでの移動・入れ替わりの見込み（分）。待ち時間の目安に、前の1組ごとに足す */
export const TURNOVER_MINUTES = 2;

/**
 * 目安の待ち時間（分、5分単位に切り上げ）。V-02・V-04。来場者・管理画面・最終受付（isPastLastCall）で同じ式を使う。
 * ahead は自分より前に待っている組数（一覧で「いま並ぶと」を出すときは待ち組数そのもの）。
 *
 * 稼働ブースのうち空いている数（free）より ahead が少なければすぐ案内できるので 0。
 * それ以外は「残っている仕事の量 ÷ ブース数」から、最初の1ブースが空くまでの時間を出す。
 * - 対応中の組は平均で半分終わっているとみなす。前に待つ組は、相談時間＋入れ替わり（TURNOVER_MINUTES）
 * - 最初に空くブースに入れるので、ほかのブースに残る分（平均で相談時間の半分ずつ）は待たない
 * 例: 学生（ブース1）で対応中1・前に2組・10分 → 5 + 12×2 = 29 → 30分
 */
export function estimateWaitMinutes(slot: Pick<BoardSlot, 'activeBooths' | 'servingNumbers' | 'avgConsultSeconds' | 'reception'>, ahead: number): number {
  const booths = Math.max(slot.activeBooths, 1);
  // 受付方式は相談開始で列から外れ、相談中の組数が分からない。職員が全員対応中とみなす（短く見せすぎない）
  const serving = slot.reception ? booths : slot.servingNumbers.length;
  if (slot.activeBooths > 0 && ahead < booths - serving) return 0;
  const consult = slot.avgConsultSeconds / 60;
  const minutes = ((serving - (booths - 1)) * (consult / 2) + ahead * (consult + TURNOVER_MINUTES)) / booths;
  return Math.max(5, Math.ceil(minutes / 5) * 5);
}

/**
 * 最終受付を過ぎたか。いま並んだときの待ち時間の目安が、閉場までの残り時間を超えるなら新しい整理券を出さない
 * （並んでも閉場までに呼ばれない見込みのため）。すぐ案内できる枠は閉場まで受け付ける
 */
export function isPastLastCall(
  slot: Pick<BoardSlot, 'activeBooths' | 'servingNumbers' | 'avgConsultSeconds' | 'waitingNumbers' | 'reception'>,
  closesAtMs: number,
  nowMs: number,
): boolean {
  const left = closesAtMs - nowMs;
  return left <= 0 || estimateWaitMinutes(slot, slot.waitingNumbers.length) * 60_000 > left;
}

/** 相談がこの時間（分）を超えたら区切りを促す。目安の1.5倍（10分なら15分） */
export function consultWarnMinutes(consultMinutes: number): number {
  return Math.ceil(consultMinutes * 1.5);
}

/** 来場者の待ち表示（V-04）: 自分の番号の前に何組いるか。列にいなければ null */
export function aheadOf(slot: Pick<BoardSlot, 'waitingNumbers'>, number: number): number | null {
  const i = slot.waitingNumbers.indexOf(number);
  return i < 0 ? null : i;
}

/** 数字だけを取り出す。全角数字（０-９）も半角にそろえる */
export function digitsOnly(value: string): string {
  return value.normalize('NFKC').replace(/\D/g, '');
}

/** 入場コード `038-4712`、スタッフコード `0384-7125`（設計書 4章 使いやすさ） */
export function formatCode(digits: string): string {
  const d = digitsOnly(digits);
  if (d.length <= 7) return d.length > 3 ? `${d.slice(0, 3)}-${d.slice(3)}` : d;
  return `${d.slice(0, 4)}-${d.slice(4, 8)}`;
}

/** スタッフコードの入力中の区切り（8桁を 4-4 で） */
export function formatStaffCode(digits: string): string {
  const d = digitsOnly(digits).slice(0, 8);
  return d.length > 4 ? `${d.slice(0, 4)}-${d.slice(4)}` : d;
}

/** m:ss */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
