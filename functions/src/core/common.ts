import { Timestamp, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { ACTIVE_TICKET_STATES, SLOT_ID_PATTERN, TTL_AFTER_CLOSE_HOURS, type EventDoc, type TicketState } from '@nt/shared';
import { fail } from './errors.js';

export const SLOT_ID = SLOT_ID_PATTERN;
export const TICKET_ID = /^[A-Za-z0-9]{1,64}$/;
/** 教員のブース番号（例: S-1） */
export const BOOTH = /^[0-9A-Za-z-]{1,16}$/;
/** PC で運用する教員ブースの数の上限 */
export const MAX_ADMIN_BOOTHS = 30;

/** 教員枠の adminBooths（既存のドキュメントに無い場合は []） */
export function adminBoothsOf(slot: { kind: string; adminBooths?: string[] }): string[] {
  return slot.kind === 'faculty' ? (slot.adminBooths ?? []) : [];
}

/** TTL（expireAt）。閉場＋TTL_AFTER_CLOSE_HOURS */
export function expireAtFor(event: EventDoc): Timestamp {
  return Timestamp.fromMillis(event.closesAt.toMillis() + TTL_AFTER_CLOSE_HOURS * 3600_000);
}

/** expireAt を持つ、イベント配下のサブコレクション（firestore.indexes.json の TTL と同じ） */
const TTL_COLLECTIONS = ['visitors', 'staff', 'tickets', 'auditLog'] as const;

/**
 * 閉場時刻が変わったとき、すでにある来場者・スタッフ・整理券・記録の期限（expireAt）を、新しい閉場時刻から付け直す。
 * 付け直さないと、閉場時刻を延ばした（開場中の延長・再開を含む）あと、古い期限で開催中に消えてしまう。
 * 400件ずつのバッチ。トランザクションの外で、閉場時刻の変更が済んだあとに呼ぶ
 */
export async function refreshExpireAt(db: Firestore, eid: string, event: EventDoc): Promise<void> {
  const expireAt = expireAtFor(event);
  for (const c of TTL_COLLECTIONS) {
    const docs = (await db.collection(`events/${eid}/${c}`).select().get()).docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      for (const d of docs.slice(i, i + 400)) batch.update(d.ref, { expireAt });
      await batch.commit();
    }
  }
}

export async function getOrFail<T>(tx: Transaction, ref: DocumentReference): Promise<T> {
  const snap = await tx.get(ref);
  if (!snap.exists) fail('not-found', 'notFound');
  return snap.data() as T;
}

export function isActive(state: TicketState): boolean {
  return (ACTIVE_TICKET_STATES as readonly TicketState[]).includes(state);
}

export function ticketIdOf(req: { ticketId?: unknown } | null | undefined): string {
  const id = req?.ticketId;
  if (typeof id !== 'string' || !TICKET_ID.test(id)) fail('invalid-argument', 'invalidInput');
  return id;
}

/**
 * 区切りのハイフン・空白を取り除き、digits 桁の数字なら返す。
 * 日本語キーボードの全角数字・全角ハイフン（０３８－４７１２）も、半角にそろえて受ける
 */
export function normalizeCode(raw: unknown, digits: number): string | null {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const code = raw.normalize('NFKC').replace(/[\s\-‐‑‒–—―−ー]/g, '');
  return new RegExp(`^\\d{${digits}}$`).test(code) ? code : null;
}

const TX_ROUNDS = 4;
const ABORTED = 10;
const INVALID_ARGUMENT = 3;

function isRetryable(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown };
  if (err.code === ABORTED) return true;
  // Emulator はロック待ちが長いとトランザクションを閉じ、SDK はこれを再試行しない（コミットはされていない）
  return err.code === INVALID_ARGUMENT && /Transaction is invalid or closed/.test(String(err.message));
}

/**
 * db.runTransaction に再試行を足したもの。
 * SDK 自身の再試行（maxAttempts）を使い切った競合も、間を空けて TX_ROUNDS 回まで試し直す。
 * それでも通らなければ contention（aborted）で返す。画面は少し待って再送してよい。
 * 関数の中で投げた HttpsError（満員など）は再試行せずにそのまま返す。
 */
export async function runTx<T>(db: Firestore, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  for (let round = 1; ; round++) {
    try {
      return await db.runTransaction(fn, { maxAttempts: 10 });
    } catch (e) {
      if (e instanceof HttpsError || !isRetryable(e)) throw e;
      if (round >= TX_ROUNDS) fail('aborted', 'contention');
      await new Promise((r) => setTimeout(r, 50 * 2 ** round + Math.random() * 100));
    }
  }
}
