// 列（queues）の操作のトランザクション内の処理。呼出・開始・完了・保留・復帰。
// 相談員の端末（staff.ts）と管理者の PC（admin.ts の queueAction）の両方から使う。
// actor は操作した人: 相談員なら uid、管理者なら null（ServingEntry.staffUid が null ＝ その列の担当なら誰でも引き継げる）。
// 読み取りはすべて済ませてから書くこと（Firestore のトランザクションは読み→書きの順しか許さない）。
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  DEFAULTS,
  isReceptionEvent,
  paths,
  staffCountOf,
  type EventDoc,
  type QueueDoc,
  type ServingEntry,
  type SlotDoc,
  type TicketDoc,
  type VisitorDoc,
} from '@nt/shared';
import { writeBoardSlot } from './board.js';
import { getOrFail } from './common.js';
import { fail } from './errors.js';
import { assertTransition } from './transitions.js';

export interface Loaded {
  event: EventDoc;
  slot: SlotDoc;
  queue: QueueDoc;
}

/** 操作する列。booth は呼出時に整理券へ入れる案内先（学生は枠の位置、教員はスタッフのブース） */
export interface QueueTarget extends Loaded {
  eid: string;
  slotId: string;
  booth: string | null;
}

export async function loadSlot(tx: Transaction, db: Firestore, eid: string, slotId: string): Promise<Loaded> {
  const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
  const slot = await getOrFail<SlotDoc>(tx, db.doc(paths.slot(eid, slotId)));
  const queue = await getOrFail<QueueDoc>(tx, db.doc(paths.queue(eid, slotId)));
  return { event, slot, queue };
}

export function saveQueue(tx: Transaction, db: Firestore, eid: string, slotId: string, l: Loaded, queue: QueueDoc, now: Date, slot: SlotDoc = l.slot): void {
  tx.set(db.doc(paths.queue(eid, slotId)), queue);
  writeBoardSlot(tx, db, eid, slotId, l.event, slot, queue, now);
}

/** 呼出・開始・完了・保留・復帰ができるのは開場前・開場中だけ（呼出だけは開場中のみ） */
export function requireStaffEvent(event: EventDoc): void {
  if (event.state !== 'scheduled' && event.state !== 'open') fail('failed-precondition', 'eventNotOpen');
}

/** 対応中の整理券を探す。相談員は自分か staffUid が null（管理者が呼んだ・強制解除された）の整理券だけ。管理者（actor が null）は列全体 */
function findServing(queue: QueueDoc, ticketId: string, actor: string | null): ServingEntry {
  const entry = queue.serving.find((s) => s.ticketId === ticketId);
  if (!entry || (actor !== null && entry.staffUid !== actor && entry.staffUid !== null)) fail('failed-precondition', 'invalidState');
  return entry;
}

/** 受付の1台で操作する列か（単一型） */
export const isReceptionQueue = (l: Loaded): boolean => l.slot.kind === 'faculty' && isReceptionEvent(l.event);

/** 新しい方の対応を始められないか（学生枠は列に1組、教員枠は相談員1人・本部のブース1つに1組まで。受付方式は呼出中が職員の人数まで） */
function isBusy(c: QueueTarget, actor: string | null): boolean {
  if (isReceptionQueue(c)) return c.queue.serving.length >= staffCountOf(c.event);
  return c.slot.kind === 'student'
    ? c.queue.serving.length > 0
    : actor === null
      ? c.queue.serving.some((s) => s.booth === c.booth)
      : c.queue.serving.some((s) => s.staffUid === actor);
}

/**
 * 列の先頭を呼ぶ。同時に対応できるのは、相談員は自分が1組まで、管理者が呼ぶときは学生枠なら列に1組・教員枠ならそのブースに1組まで。
 * 学生枠は1ブース1組なので、誰が呼んだ整理券であっても対応中がいれば busy。
 */
export async function callNextOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, now: Date): Promise<{ ticketId: string; number: number }> {
  if (c.event.state !== 'open') fail('failed-precondition', 'eventNotOpen');
  if (isBusy(c, actor)) fail('failed-precondition', 'busy');
  const head = c.queue.waiting[0];
  if (!head) fail('failed-precondition', 'queueEmpty');

  const ticketRef = db.doc(paths.ticket(c.eid, head.ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'calling');

  const ts = Timestamp.fromDate(now);
  const entry: ServingEntry = { ...head, state: 'calling', booth: c.booth, staffUid: actor, since: ts };
  const queue: QueueDoc = { ...c.queue, waiting: c.queue.waiting.slice(1), serving: [...c.queue.serving, entry], updatedAt: ts };
  tx.update(ticketRef, { state: 'calling', booth: c.booth, staffUid: actor, calledAt: ts });
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
  return { ticketId: head.ticketId, number: head.number };
}

/**
 * 相談開始。受付方式（単一型）は、受付に来た時点で対応終了にする（職員の端末がなく、相談の終わりは記録しない）。
 * それ以外は相談中にし、完了（completeConsultOp）を待つ
 */
export async function startConsultOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, ticketId: string, now: Date): Promise<void> {
  if (isReceptionQueue(c)) await receiveOp(tx, db, c, actor, ticketId, now);
  else await startInProgress(tx, db, c, actor, ticketId, now);
}

/** 受付方式の相談開始: 呼出中 → 対応終了。問診メモはすぐ消す。相談時間は分からないので目安の材料には入れない */
async function receiveOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, ticketId: string, now: Date): Promise<void> {
  findServing(c.queue, ticketId, actor);
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'in_progress');
  const visitorRef = db.doc(paths.visitor(c.eid, ticket.visitorUid));
  const visitorSnap = await tx.get(visitorRef);

  const ts = Timestamp.fromDate(now);
  const queue: QueueDoc = { ...c.queue, serving: c.queue.serving.filter((s) => s.ticketId !== ticketId), updatedAt: ts };
  // startedAt は入れない（統計の平均相談時間に 0 秒が混ざるため）
  tx.update(ticketRef, { state: 'completed', completedAt: ts, memo: null, staffUid: actor });
  if (visitorSnap.exists && (visitorSnap.data() as VisitorDoc).activeTicketId === ticketId) tx.update(visitorRef, { activeTicketId: null });
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
}

async function startInProgress(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, ticketId: string, now: Date): Promise<void> {
  findServing(c.queue, ticketId, actor);
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'in_progress');
  const ts = Timestamp.fromDate(now);
  const queue: QueueDoc = {
    ...c.queue,
    serving: c.queue.serving.map((s) => (s.ticketId === ticketId ? { ...s, state: 'in_progress' as const, staffUid: actor, since: ts } : s)),
    updatedAt: ts,
  };
  tx.update(ticketRef, { state: 'in_progress', startedAt: ts, staffUid: actor });
  // 呼出中→相談中では board の中身が変わらない。書くと更新時刻だけが変わり、購読中の全員に配信されるので書かない
  tx.set(db.doc(paths.queue(c.eid, c.slotId)), queue);
}

/** 完了。問診メモをすぐ消し、相談時間を目安時間の材料にする */
export async function completeConsultOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, ticketId: string, now: Date): Promise<void> {
  findServing(c.queue, ticketId, actor);
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'completed');
  const visitorRef = db.doc(paths.visitor(c.eid, ticket.visitorUid));
  const visitorSnap = await tx.get(visitorRef);

  const ts = Timestamp.fromDate(now);
  const seconds = ticket.startedAt ? Math.max(0, Math.round((now.getTime() - ticket.startedAt.toMillis()) / 1000)) : null;
  const queue: QueueDoc = {
    ...c.queue,
    serving: c.queue.serving.filter((s) => s.ticketId !== ticketId),
    recentDurations: seconds === null ? c.queue.recentDurations : [seconds, ...c.queue.recentDurations].slice(0, DEFAULTS.recentDurationsSize),
    updatedAt: ts,
  };
  tx.update(ticketRef, { state: 'completed', completedAt: ts, memo: null, staffUid: actor });
  if (visitorSnap.exists && (visitorSnap.data() as VisitorDoc).activeTicketId === ticketId) {
    tx.update(visitorRef, { activeTicketId: null });
  }
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
}

/** 保留（内部の state 名は skipped）。skipReturnMinutes 以内なら復帰できる */
export async function skipTicketOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string | null, ticketId: string, now: Date): Promise<void> {
  const entry = findServing(c.queue, ticketId, actor);
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'skipped');
  const ts = Timestamp.fromDate(now);
  const deadline = Timestamp.fromMillis(now.getTime() + c.event.skipReturnMinutes * 60_000);
  const queue: QueueDoc = {
    ...c.queue,
    serving: c.queue.serving.filter((s) => s.ticketId !== ticketId),
    skipped: [...c.queue.skipped, { ticketId, number: entry.number, skippedAt: ts, returnDeadline: deadline }],
    updatedAt: ts,
  };
  // booth は残す（来場者が復帰のために向かう先。V-07）
  tx.update(ticketRef, { state: 'skipped', skippedAt: ts, returnDeadline: deadline, staffUid: null });
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
}

/**
 * 復帰。期限内なら待ち列の、番号の順の位置へ戻す（上限を超えてもよい）。
 * 列はいつも番号（発券の順）の小さい順。保留から戻った人が何人いても、先に発券した人から呼ばれる
 */
export async function returnTicketOp(tx: Transaction, db: Firestore, c: QueueTarget, ticketId: string, now: Date): Promise<void> {
  const entry = c.queue.skipped.find((s) => s.ticketId === ticketId);
  if (!entry) fail('failed-precondition', 'invalidState');
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  assertTransition(ticket.state, 'waiting');
  if (now.getTime() > entry.returnDeadline.toMillis()) fail('failed-precondition', 'returnExpired');

  const ts = Timestamp.fromDate(now);
  const queue: QueueDoc = {
    ...c.queue,
    skipped: c.queue.skipped.filter((s) => s.ticketId !== ticketId),
    waiting: insertByNumber(c.queue.waiting, { ticketId, number: entry.number }),
    updatedAt: ts,
  };
  tx.update(ticketRef, { state: 'waiting', returnDeadline: null });
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
}

/**
 * 保留から戻られた方の相談を、その場で始める（復帰→呼出→開始を1回で行う）。
 * 先に呼ぶ番号の方が待っていれば notNext で断り、何も変えない
 */
export async function returnAndStartOp(tx: Transaction, db: Firestore, c: QueueTarget, actor: string, ticketId: string, now: Date): Promise<void> {
  if (c.event.state !== 'open') fail('failed-precondition', 'eventNotOpen');
  // 受付方式に「相談中」はない。列に戻してから呼ぶ
  if (isReceptionQueue(c)) fail('invalid-argument', 'invalidInput');
  if (isBusy(c, actor)) fail('failed-precondition', 'busy');
  const held = c.queue.skipped.find((s) => s.ticketId === ticketId);
  if (!held) fail('failed-precondition', 'invalidState');
  if (now.getTime() > held.returnDeadline.toMillis()) fail('failed-precondition', 'returnExpired');
  const head = c.queue.waiting[0];
  if (head && head.number < held.number) fail('failed-precondition', 'notNext');
  const ticketRef = db.doc(paths.ticket(c.eid, ticketId));
  const ticket = await getOrFail<TicketDoc>(tx, ticketRef);
  if (ticket.state !== 'skipped') fail('failed-precondition', 'invalidState');

  const ts = Timestamp.fromDate(now);
  const entry: ServingEntry = { ticketId, number: held.number, state: 'in_progress', booth: c.booth, staffUid: actor, since: ts };
  const queue: QueueDoc = {
    ...c.queue,
    skipped: c.queue.skipped.filter((s) => s.ticketId !== ticketId),
    serving: [...c.queue.serving, entry],
    updatedAt: ts,
  };
  tx.update(ticketRef, { state: 'in_progress', booth: c.booth, staffUid: actor, calledAt: ts, startedAt: ts, returnDeadline: null });
  saveQueue(tx, db, c.eid, c.slotId, c, queue, now);
}

/** 番号の小さい順を保ったまま入れる。同じ番号はない前提で、等しければ後ろへ */
export function insertByNumber<T extends { number: number }>(list: readonly T[], item: T): T[] {
  const i = list.findIndex((x) => x.number > item.number);
  return i < 0 ? [...list, item] : [...list.slice(0, i), item, ...list.slice(i)];
}
