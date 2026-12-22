// 開場・閉場（A-05・3.4）。定期処理（P2-4）もここを呼ぶ。
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { PURGE_AFTER_CLOSE_MS, paths, type EventDoc, type QueueDoc, type TicketDoc } from '@nt/shared';
import { rebuildBoard } from './board.js';
import { getOrFail, isActive, refreshExpireAt, runTx } from './common.js';
import { fail } from './errors.js';

/** scheduled → open。すでに open なら何もしない（false を返す） */
export async function openEvent(db: Firestore, eid: string, now: Date): Promise<boolean> {
  return runTx(db, async (tx) => {
    const ref = db.doc(paths.event(eid));
    const event = await getOrFail<EventDoc>(tx, ref);
    if (event.state === 'open') return false;
    if (event.state !== 'scheduled') fail('failed-precondition', 'invalidState');
    const next: EventDoc = { ...event, state: 'open', updatedAt: Timestamp.fromDate(now) };
    await rebuildBoard(tx, db, eid, next, now);
    tx.update(ref, { state: 'open', updatedAt: next.updatedAt });
    return true;
  });
}

export { PURGE_AFTER_CLOSE_MS };

/**
 * closed → open（もう一度開場する）。閉場から1時間以内（削除前）の回だけ。新しい閉場時刻は、いまと開場時刻より後。
 * 閉場で無効にした整理券・消した問診メモは戻らない。担当（スタッフの席）は閉場で外していないのでそのまま使える。
 * closedAt を消す（残すと、定期処理が古い閉場から1時間後に削除してしまう）。ごみ箱に入れていたらアーカイブに戻す。
 * 閉場時刻が延びるので、来場者・スタッフ・整理券・記録の期限（expireAt）も付け直す
 */
export async function reopenEvent(db: Firestore, eid: string, closesAt: Timestamp, now: Date): Promise<EventDoc> {
  const ref = db.doc(paths.event(eid));
  const next = await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, ref);
    if (event.state === 'purged') fail('failed-precondition', 'eventPurged');
    if (event.state !== 'closed') fail('failed-precondition', 'invalidState');
    const purgeAt = (event.closedAt?.toMillis() ?? event.closesAt.toMillis()) + PURGE_AFTER_CLOSE_MS;
    if (now.getTime() >= purgeAt) fail('failed-precondition', 'reopenExpired');
    if (closesAt.toMillis() <= now.getTime() || closesAt.toMillis() <= event.opensAt.toMillis()) fail('invalid-argument', 'invalidInput');
    const ts = Timestamp.fromDate(now);
    const reopened: EventDoc = { ...event, state: 'open', closesAt, updatedAt: ts };
    delete reopened.closedAt;
    delete reopened.trashed;
    await rebuildBoard(tx, db, eid, reopened, now);
    tx.update(ref, { state: 'open', closesAt, closedAt: FieldValue.delete(), trashed: FieldValue.delete(), updatedAt: ts });
    return reopened;
  });
  await refreshExpireAt(db, eid, next);
  return next;
}

const BATCH = 400;

/**
 * open（または scheduled）→ closed。残っている整理券を expired（相談中は completed）にし、問診メモを全削除する。
 * 1. まず状態を closed にする（以降の発券・呼出は eventNotOpen で止まり、購読もルールで止まる。7.4-4）
 * 2. 入場記録の有効な整理券と列を空にし、整理券を閉じて memo を消す（件数が多いのでトランザクションではなくバッチで）
 * すでに closed / purged なら何もしない（false を返す）。途中で失敗しても、もう一度呼べば続きから進む。
 */
export async function closeEvent(db: Firestore, eid: string, now: Date): Promise<boolean> {
  const ref = db.doc(paths.event(eid));
  const changed = await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, ref);
    if (event.state === 'closed' || event.state === 'purged') return false;
    const ts = Timestamp.fromDate(now);
    // closedAt: 閉場の1時間後の削除は、予定の閉場時刻ではなく実際に閉場した時刻から数える（早めに閉場したときも）
    tx.update(ref, { state: 'closed', closedAt: ts, updatedAt: ts });
    return true;
  });
  await expireRemaining(db, eid, now);
  return changed;
}

/**
 * 閉場後の後片付け。closed のイベントに対して何度呼んでもよい。
 * 相談中の方は最後まで相談できる: 整理券は無効にせず、閉場の時刻で完了にする（閉場後は端末から操作できないため）。
 * 有効な整理券を閉じるのは最後。途中で失敗しても有効な整理券が残っているので、定期処理が続きを行う
 */
export async function expireRemaining(db: Firestore, eid: string, now: Date): Promise<number> {
  const ts = Timestamp.fromDate(now);
  const inBatches = async <T>(items: T[], write: (batch: FirebaseFirestore.WriteBatch, item: T) => void) => {
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = db.batch();
      for (const item of items.slice(i, i + BATCH)) write(batch, item);
      await batch.commit();
    }
  };
  // 入場記録の有効な整理券を外す（残すと、もう一度開場したときに画面が「1枚まで」と止めてしまう）
  const holders = await db.collection(`events/${eid}/visitors`).where('activeTicketId', '!=', null).get();
  await inBatches(holders.docs, (b, d) => b.update(d.ref, { activeTicketId: null }));

  const queues = (await db.collection(`events/${eid}/queues`).get()).docs.filter((d) => {
    const q = d.data() as QueueDoc;
    return q.waiting.length + q.serving.length + q.skipped.length > 0;
  });
  await inBatches(queues, (b, d) => b.update(d.ref, { waiting: [], serving: [], skipped: [], updatedAt: ts }));

  // 完了・キャンセル済みの memo は消してあるが、念のため残りも消す（memo は索引から外しているので全件読んで選ぶ）
  const tickets = (await db.collection(paths.tickets(eid)).get()).docs;
  const isLive = (d: (typeof tickets)[number]) => isActive((d.data() as TicketDoc).state);
  await inBatches(tickets.filter((d) => !isLive(d) && d.get('memo') !== null), (b, d) => b.update(d.ref, { memo: null }));
  const live = tickets.filter(isLive);
  await inBatches(live, (b, d) =>
    b.update(
      d.ref,
      (d.data() as TicketDoc).state === 'in_progress'
        ? { state: 'completed', completedAt: ts, memo: null }
        : { state: 'expired', expiredAt: ts, memo: null, returnDeadline: null },
    ),
  );
  return live.length;
}
