// 管理者の関数（A-01〜A-07）。callable は `admin` の1つで、op で振り分ける。
// 呼べるのは運営アカウントのログイン（カスタムトークン）だけで、op ごとに必要な権限はロールで決まる（authorizeOperator・shared の roles.ts）。
import { FieldPath, FieldValue, Timestamp, type Firestore, type Transaction, type WriteBatch } from 'firebase-admin/firestore';
import {
  DEFAULTS,
  EVENT_KINDS,
  FACULTY_SLOT_ID,
  QUEUE_ACTIONS,
  RECEPTION_BOOTH,
  eventHasFaculty,
  eventHasStudents,
  isReceptionEvent,
  paths,
  type AdminRequest,
  type AuditAction,
  type AuditLogDoc,
  type BoardDoc,
  type BoardSlot,
  type CallNextResponse,
  type CreateEventResponse,
  type DashboardResponse,
  type EmptyTrashResponse,
  type EventDoc,
  type EventKind,
  type EventSettings,
  type FacultyProfile,
  type FacultySlotDoc,
  type ImportSlotsResponse,
  type OperatorAuditDoc,
  type PreviewStatsResponse,
  type QueueDoc,
  type SecretCodesDoc,
  type SlotDoc,
  type SlotRowError,
  type StaffDoc,
  type StudentSlotDoc,
  type StudentSlotInput,
  type TicketDoc,
  type ViewCodesResponse,
} from '@nt/shared';
import { rebuildBoard, writeBoardSlot, type BoardOverrides } from './board.js';
import { generateCode } from './codes.js';
import { BOOTH, MAX_ADMIN_BOOTHS, SLOT_ID, adminBoothsOf, expireAtFor, getOrFail, refreshExpireAt, runTx, ticketIdOf } from './common.js';
import type { Caller, Deps } from './context.js';
import { fail } from './errors.js';
import { listActiveEvents } from './event.js';
import { closeEvent, openEvent, reopenEvent } from './lifecycle.js';
import * as operators from './operators.js';
import { callNextOp, completeConsultOp, loadSlot, requireStaffEvent, returnTicketOp, skipTicketOp, startConsultOp, type QueueTarget } from './queueOps.js';
import { containsContact, csvToSlots, normalizeConsultMinutes, normalizeFacultyProfile, normalizeStudentSlot } from './slotInput.js';
import { validQueueLimit, validStaffCount } from './staff.js';
import { buildStats } from './stats.js';

const EID = /^[A-Za-z0-9_-]{1,64}$/;

type Writer = Transaction | WriteBatch;

function audit(
  w: Writer,
  db: Firestore,
  eid: string,
  event: EventDoc,
  me: Caller,
  action: AuditAction,
  target: string | null,
  detail: AuditLogDoc['detail'],
  now: Date,
): void {
  const doc: AuditLogDoc = {
    at: Timestamp.fromDate(now),
    action,
    actor: { uid: me.uid, role: 'admin' },
    target,
    detail,
    expireAt: expireAtFor(event),
  };
  (w as Transaction).create(db.collection(paths.auditLog(eid)).doc(), doc);
}

/** 削除済み（purged）の回は、名前の変更とフォルダ・ごみ箱の移動しかできない。ほかの操作は理由つきで断る */
function assertNotPurged(event: EventDoc): void {
  if (event.state === 'purged') fail('failed-precondition', 'eventPurged');
}

function eidOf(req: { eid?: unknown }): string {
  if (typeof req.eid !== 'string' || !EID.test(req.eid)) fail('invalid-argument', 'invalidInput');
  return req.eid;
}

// ---------------------------------------------------------------------------
// A-02 イベント設定
// ---------------------------------------------------------------------------

function parseTime(value: unknown): Timestamp {
  if (typeof value !== 'string') fail('invalid-argument', 'invalidInput');
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) fail('invalid-argument', 'invalidInput');
  return Timestamp.fromMillis(ms);
}

function intIn(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail('invalid-argument', 'invalidInput');
  return value;
}

export function validateSettings(s: Omit<EventSettings, 'kind'>) {
  const title = typeof s.title === 'string' ? s.title.trim() : '';
  if (title === '' || [...title].length > 60) fail('invalid-argument', 'invalidInput');
  const opensAt = parseTime(s.opensAt);
  const closesAt = parseTime(s.closesAt);
  if (closesAt.toMillis() <= opensAt.toMillis()) fail('invalid-argument', 'invalidInput');
  const consultMinutes = intIn(s.consultMinutes, 1, 60);
  const skipReturnMinutes = intIn(s.skipReturnMinutes, 1, 60);
  if (!Array.isArray(s.themes) || s.themes.length === 0 || s.themes.length > 20) fail('invalid-argument', 'invalidInput');
  const themes = s.themes.map((t) => (typeof t === 'string' ? t.trim() : ''));
  if (themes.some((t) => t === '' || [...t].length > 20) || new Set(themes).size !== themes.length) fail('invalid-argument', 'invalidInput');
  if (containsContact(title) || themes.some(containsContact)) fail('invalid-argument', 'containsContact');
  return { title, opensAt, closesAt, consultMinutes, skipReturnMinutes, themes };
}

/** 職員の人数は単一型だけ。省略なら undefined */
function staffCountInput(kind: EventKind | undefined, value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!isReceptionEvent({ kind }) || !validStaffCount(value)) fail('invalid-argument', 'invalidInput');
  return value;
}

const DEFAULT_FACULTY_PROFILE: FacultyProfile = {
  title: '職員による個別相談',
  fields: ['カリキュラム', '入試', '卒業後の進路'],
  description: '',
};

async function createEvent(deps: Deps, me: Caller, settings: EventSettings): Promise<CreateEventResponse> {
  const { db } = deps;
  const now = deps.now();
  const kind = (settings as { kind?: unknown } | null | undefined)?.kind;
  if (!(EVENT_KINDS as readonly unknown[]).includes(kind)) fail('invalid-argument', 'invalidInput');
  const v = validateSettings(settings ?? ({} as EventSettings));
  const staffCount = staffCountInput(kind as EventKind, settings.staffCount) ?? (isReceptionEvent({ kind: kind as EventKind }) ? DEFAULTS.staffCount.default : undefined);
  const ts = Timestamp.fromDate(now);
  const ref = db.collection('events').doc();
  const event: EventDoc = { kind: kind as EventKind, ...v, ...(staffCount !== undefined ? { staffCount } : {}), state: 'scheduled', nextTicketNumber: DEFAULTS.firstTicketNumber, paused: false, updatedAt: ts };
  // ブース型には教員がいないので、教員コードも教員枠も作らない
  const hasFaculty = eventHasFaculty(event);
  const faculty: FacultySlotDoc = {
    kind: 'faculty',
    order: 1000,
    paused: false,
    queueLimit: DEFAULTS.facultyQueueLimit.default,
    consultMinutes: null,
    updatedAt: ts,
    profile: DEFAULT_FACULTY_PROFILE,
    location: null,
    occupant: null,
    adminBooths: [],
  };

  await runTx(db, async (tx) => {
    // コードは、受付中のほかのイベントのコードとも重ならないように作る（読み取りは書き込みの前）
    const others = await otherActiveCodes(tx, db, null);
    const entryCode = generateCode(7, others);
    const codes: SecretCodesDoc = { entryCode, facultyCode: hasFaculty ? generateCode(8, [...others, entryCode]) : null, slotCodes: {}, updatedAt: ts };
    tx.create(ref, event);
    tx.create(db.doc(paths.secretCodes(ref.id)), codes);
    if (hasFaculty) {
      tx.create(db.doc(paths.slot(ref.id, FACULTY_SLOT_ID)), faculty);
      tx.create(db.doc(paths.queue(ref.id, FACULTY_SLOT_ID)), emptyQueue('faculty', ts));
      writeBoardSlot(tx, db, ref.id, FACULTY_SLOT_ID, event, faculty, emptyQueue('faculty', ts), now);
    } else {
      tx.set(db.doc(paths.board(ref.id)), { slots: {}, paused: false, updatedAt: ts });
    }
    audit(tx, db, ref.id, event, me, 'event.create', ref.id, { title: v.title, kind: event.kind ?? null }, now);
  });
  return { eid: ref.id };
}

function emptyQueue(kind: SlotDoc['kind'], ts: Timestamp): QueueDoc {
  return { kind, booths: [], waiting: [], skipped: [], serving: [], recentDurations: [], updatedAt: ts };
}

async function updateEvent(deps: Deps, me: Caller, eid: string, patch: Partial<Omit<EventSettings, 'kind'>>): Promise<void> {
  // イベントの種類は作成時に固定。送られても黙って無視せず断る
  if (patch && typeof patch === 'object' && 'kind' in patch) fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  const ref = db.doc(paths.event(eid));
  let moved: EventDoc | null = null;
  await runTx(db, async (tx) => {
    moved = null;
    const event = await getOrFail<EventDoc>(tx, ref);
    const current: Omit<EventSettings, 'kind'> = {
      title: event.title,
      opensAt: new Date(event.opensAt.toMillis()).toISOString(),
      closesAt: new Date(event.closesAt.toMillis()).toISOString(),
      consultMinutes: event.consultMinutes,
      skipReturnMinutes: event.skipReturnMinutes,
      themes: event.themes,
    };
    // 削除済みの回は名前だけ変えられる（記録は消えているので、ボードの作り直しも監査もしない。フォルダの移動と同じ扱い）
    if (event.state === 'purged') {
      const keys = Object.keys(patch ?? {});
      if (keys.length === 0 || keys.some((k) => k !== 'title')) fail('failed-precondition', 'eventPurged');
      tx.update(ref, { title: validateSettings({ ...current, title: patch.title as string }).title });
      return;
    }
    const staffCount = staffCountInput(event.kind, patch?.staffCount);
    const v = { ...validateSettings({ ...current, ...(patch ?? {}) }), ...(staffCount !== undefined ? { staffCount } : {}) };
    // 開場中に開場時刻を未来へ変えたら開場前に戻す（入力違いで開場してしまったときの戻し方）。
    // 入場した方・整理券があるときは、締め出すことになるので断る。閉場後（削除前）は状態を変えない（開き直しは reopenEvent）
    let state = event.state;
    if (state === 'open' && v.opensAt.toMillis() > now.getTime()) {
      const [visitors, tickets] = await Promise.all([
        tx.get(db.collection(`events/${eid}/visitors`).limit(1)),
        tx.get(db.collection(paths.tickets(eid)).limit(1)),
      ]);
      if (!visitors.empty || !tickets.empty) fail('failed-precondition', 'eventStarted');
      state = 'scheduled';
    }
    const next: EventDoc = { ...event, ...v, state, updatedAt: Timestamp.fromDate(now) };
    await rebuildBoard(tx, db, eid, next, now);
    tx.update(ref, { ...v, state, updatedAt: next.updatedAt });
    const detail: Record<string, string> = { fields: Object.keys(patch ?? {}).sort().join(',') };
    if (state !== event.state) detail.state = state;
    audit(tx, db, eid, next, me, 'event.update', eid, detail, now);
    if (v.closesAt.toMillis() !== event.closesAt.toMillis()) moved = next;
  });
  // 閉場時刻が変わったら、すでにある来場者・スタッフ・整理券・記録の期限（TTL）も付け直す
  if (moved) await refreshExpireAt(db, eid, moved);
}

/** フォルダの名前の上限（文字数）。Room 一覧の見出しに収まる長さ */
export const FOLDER_MAX_LENGTH = 30;

/** Room 一覧のフォルダに入れる。表示のためだけの値なので、閉場・削除済みでも動かせ、ボードは作り直さない */
async function setEventFolder(deps: Deps, me: Caller, eid: string, folder: unknown): Promise<void> {
  if (folder !== null && typeof folder !== 'string') fail('invalid-argument', 'invalidInput');
  const name = typeof folder === 'string' ? folder.trim().replace(/\s+/g, ' ') : '';
  if ([...name].length > FOLDER_MAX_LENGTH) fail('invalid-argument', 'invalidInput');
  if (containsContact(name)) fail('invalid-argument', 'containsContact');
  const { db } = deps;
  const now = deps.now();
  const ref = db.doc(paths.event(eid));
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, ref);
    const next = name === '' ? null : name;
    if ((event.folder ?? null) === next) return;
    tx.update(ref, { folder: next });
    // 削除済みのイベントは記録も消してあるので、新しく残さない
    if (event.state !== 'purged') audit(tx, db, eid, event, me, 'event.update', eid, { fields: 'folder' }, now);
  });
}

/**
 * ごみ箱に入れる・戻す。閉場後のイベントは自動ではアーカイブに入り、ごみ箱へは運営が手で移す。
 * 入れられるのは閉場後（closed・purged）のイベントだけ。ごみ箱を空にする（emptyTrash）で消えるのは削除が済んだ（purged）ものだけなので、
 * 閉場後1時間以内（削除前）のイベントを入れても、整理券の削除前に完全削除が走ることはない。表示のためだけの値でボードは作り直さない
 */
async function setEventTrashed(deps: Deps, eid: string, trashed: unknown): Promise<void> {
  if (typeof trashed !== 'boolean') fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const ref = db.doc(paths.event(eid));
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, ref);
    if ((event.trashed ?? false) === trashed) return;
    if (trashed && event.state !== 'purged' && event.state !== 'closed') fail('failed-precondition', 'invalidState');
    tx.update(ref, { trashed });
  });
}

// ---------------------------------------------------------------------------
// A-03 コード
// ---------------------------------------------------------------------------

/** いま使われているすべてのコード（新しいコードの先頭4桁を重ねないため） */
export function allCodes(codes: SecretCodesDoc): string[] {
  return [codes.entryCode, ...(codes.facultyCode ? [codes.facultyCode] : []), ...Object.values(codes.slotCodes ?? {})];
}

/**
 * ほかの受付中（scheduled / open）のイベントのコードすべて。新しいコードを作るとき、これとも重ならないようにする。
 * 入場コード・スタッフコードは、コードだけでイベントを決める（visitor.enterEvent・staff.staffLogin）ので、
 * 受付中のイベントのあいだで同じコード・先頭4桁が重なると、どのイベントか決められない。
 * トランザクションの最初（書き込みの前）に呼ぶ
 */
export async function otherActiveCodes(tx: Transaction, db: Firestore, exceptEid: string | null): Promise<string[]> {
  const events = await tx.get(db.collection('events').where('state', 'in', ['scheduled', 'open']));
  const ids = events.docs.map((d) => d.id).filter((id) => id !== exceptEid);
  const snaps = await Promise.all(ids.map((id) => tx.get(db.doc(paths.secretCodes(id)))));
  return snaps.flatMap((snap) => (snap.exists ? allCodes(snap.data() as SecretCodesDoc) : []));
}

async function codesResponse(tx: Transaction, db: Firestore, eid: string, codes: SecretCodesDoc): Promise<ViewCodesResponse> {
  const slots = await tx.get(db.collection(paths.slots(eid)).orderBy('order'));
  const slotCodes = slots.docs
    .map((d) => ({ id: d.id, slot: d.data() as SlotDoc }))
    .filter((x): x is { id: string; slot: StudentSlotDoc } => x.slot.kind === 'student')
    .map(({ id, slot }) => ({
      slotId: id,
      label: [slot.location, slot.profile.nickname].filter(Boolean).join(' '),
      code: codes.slotCodes?.[id] ?? '',
    }));
  return { entryCode: codes.entryCode, facultyCode: codes.facultyCode ?? null, slotCodes };
}

async function viewCodes(deps: Deps, me: Caller, eid: string): Promise<ViewCodesResponse> {
  const { db } = deps;
  const now = deps.now();
  return runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    const codes = await getOrFail<SecretCodesDoc>(tx, db.doc(paths.secretCodes(eid)));
    const res = await codesResponse(tx, db, eid, codes);
    audit(tx, db, eid, event, me, 'code.view', null, {}, now);
    return res;
  });
}

/** 再発行。入場済みの来場者・ログイン済みのスタッフはそのまま使える（クレームは付いたまま） */
async function reissueCode(deps: Deps, me: Caller, eid: string, kind: 'entry' | 'faculty' | 'slot', slotId: unknown): Promise<ViewCodesResponse> {
  if (kind !== 'entry' && kind !== 'faculty' && kind !== 'slot') fail('invalid-argument', 'invalidInput');
  if (kind === 'slot' && (typeof slotId !== 'string' || !SLOT_ID.test(slotId))) fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  return runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    if (kind === 'faculty' && !eventHasFaculty(event)) fail('failed-precondition', 'noFacultySlot');
    if (kind === 'slot' && !eventHasStudents(event)) fail('failed-precondition', 'noStudentSlots');
    const ref = db.doc(paths.secretCodes(eid));
    const codes = await getOrFail<SecretCodesDoc>(tx, ref);
    const avoid = [...allCodes(codes), ...(await otherActiveCodes(tx, db, eid))];
    const next: SecretCodesDoc = { ...codes, slotCodes: { ...(codes.slotCodes ?? {}) }, updatedAt: Timestamp.fromDate(now) };
    if (kind === 'entry') next.entryCode = generateCode(7, avoid);
    else if (kind === 'faculty') next.facultyCode = generateCode(8, avoid);
    else {
      const slot = await getOrFail<SlotDoc>(tx, db.doc(paths.slot(eid, slotId as string)));
      if (slot.kind !== 'student') fail('invalid-argument', 'invalidInput');
      next.slotCodes[slotId as string] = generateCode(8, avoid);
    }
    const res = await codesResponse(tx, db, eid, next);
    tx.set(ref, next);
    audit(tx, db, eid, event, me, 'code.reissue', kind === 'slot' ? (slotId as string) : null, { kind }, now);
    return res;
  });
}

// ---------------------------------------------------------------------------
// A-04 枠の登録
// ---------------------------------------------------------------------------

function failRows(rows: SlotRowError[]): never {
  const contact = rows.some((r) => r.message.includes('URL'));
  fail('invalid-argument', contact ? 'containsContact' : 'invalidInput', { rows });
}

/** 学生枠をまとめて登録・更新する。1件でも誤りがあれば何も書かない */
async function saveStudentSlots(deps: Deps, me: Caller, eid: string, inputs: StudentSlotInput[], action: AuditAction): Promise<string[]> {
  const { db } = deps;
  const now = deps.now();
  const ts = Timestamp.fromDate(now);
  return runTx(db, async (tx) => {
    // ---- 読み取り ----
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    if (!eventHasStudents(event)) fail('failed-precondition', 'noStudentSlots');
    const codesRef = db.doc(paths.secretCodes(eid));
    const codes = await getOrFail<SecretCodesDoc>(tx, codesRef);
    const others = await otherActiveCodes(tx, db, eid);
    const existing = await Promise.all(
      inputs.map(async (s) => {
        if (!s.id) return null;
        const [slot, queue] = await Promise.all([tx.get(db.doc(paths.slot(eid, s.id))), tx.get(db.doc(paths.queue(eid, s.id)))]);
        return slot.exists && queue.exists ? { slot: slot.data() as SlotDoc, queue: queue.data() as QueueDoc } : null;
      }),
    );
    const rows: SlotRowError[] = [];
    existing.forEach((e, i) => {
      if (e && e.slot.kind !== 'student') rows.push({ row: i + 1, field: 'id', message: '学生枠ではありません' });
    });
    if (rows.length > 0) failRows(rows);

    // ---- 書く内容を決める ----
    const overrides: BoardOverrides = new Map();
    const writes: { id: string; slot: StudentSlotDoc; queue: QueueDoc; created: boolean }[] = [];
    inputs.forEach((s, i) => {
      const id = s.id ?? db.collection(paths.slots(eid)).doc().id;
      const old = existing[i];
      const profileBase = { nickname: s.nickname, department: s.department, bio: s.bio, tags: s.tags };
      if (old) {
        const prev = old.slot as StudentSlotDoc;
        const slot: StudentSlotDoc = {
          ...prev,
          profile: profileBase,
          location: s.location,
          order: s.order,
          consultMinutes: s.consultMinutes !== undefined ? s.consultMinutes : (prev.consultMinutes ?? null),
          adminManaged: prev.adminManaged === true,
          updatedAt: ts,
        };
        // 占有中なら、案内先のブース（queues.booths）も新しい位置にそろえる
        const queue: QueueDoc = { ...old.queue, booths: old.queue.booths.map((b) => ({ ...b, booth: s.location })) };
        writes.push({ id, slot, queue, created: false });
      } else {
        const slot: StudentSlotDoc = {
          kind: 'student',
          order: s.order,
          paused: false,
          queueLimit: DEFAULTS.studentQueueLimit.default,
          consultMinutes: s.consultMinutes ?? null,
          updatedAt: ts,
          profile: profileBase,
          location: s.location,
          occupant: null,
          adminManaged: false,
        };
        writes.push({ id, slot, queue: emptyQueue('student', ts), created: true });
      }
    });
    for (const w of writes) overrides.set(w.id, { slot: w.slot, queue: w.queue });
    await rebuildBoard(tx, db, eid, event, now, overrides);

    // 新しい枠には、その枠専用のスタッフコードを作る
    const slotCodes = { ...(codes.slotCodes ?? {}) };
    for (const w of writes) {
      if (!Object.hasOwn(slotCodes, w.id)) slotCodes[w.id] = generateCode(8, [...others, ...allCodes({ ...codes, slotCodes })]);
    }

    // ---- 書き込み ----
    for (const w of writes) {
      tx.set(db.doc(paths.slot(eid, w.id)), w.slot);
      if (w.created) tx.create(db.doc(paths.queue(eid, w.id)), w.queue);
      else tx.update(db.doc(paths.queue(eid, w.id)), { booths: w.queue.booths });
    }
    tx.update(codesRef, { slotCodes, updatedAt: ts });
    audit(tx, db, eid, event, me, action, inputs.length === 1 ? writes[0]!.id : null, { count: inputs.length }, now);
    return writes.map((w) => w.id);
  });
}

async function importSlots(deps: Deps, me: Caller, eid: string, csv: unknown): Promise<ImportSlotsResponse> {
  if (typeof csv !== 'string' || csv.length > 200_000) fail('invalid-argument', 'invalidInput');
  const { slots, errors } = csvToSlots(csv);
  if (errors.length > 0) failRows(errors);
  return { slotIds: await saveStudentSlots(deps, me, eid, slots, 'slot.import') };
}

async function upsertSlot(deps: Deps, me: Caller, eid: string, input: StudentSlotInput): Promise<ImportSlotsResponse> {
  const errors: SlotRowError[] = [];
  const slot = normalizeStudentSlot(input ?? ({} as StudentSlotInput), 1, errors);
  if (errors.length > 0) failRows(errors);
  return { slotIds: await saveStudentSlots(deps, me, eid, [slot], 'slot.update') };
}

async function updateFacultyProfile(deps: Deps, me: Caller, eid: string, input: FacultyProfile): Promise<void> {
  const errors: SlotRowError[] = [];
  const profile = normalizeFacultyProfile(input, errors);
  if (errors.length > 0) failRows(errors);
  const { db } = deps;
  const now = deps.now();
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    if (!eventHasFaculty(event)) fail('failed-precondition', 'noFacultySlot');
    await getOrFail<SlotDoc>(tx, db.doc(paths.slot(eid, FACULTY_SLOT_ID)));
    tx.update(db.doc(paths.slot(eid, FACULTY_SLOT_ID)), { profile, updatedAt: Timestamp.fromDate(now) });
    audit(tx, db, eid, event, me, 'slot.update', FACULTY_SLOT_ID, {}, now);
  });
}

function slotIdOf(value: unknown): string {
  if (typeof value !== 'string' || !SLOT_ID.test(value)) fail('invalid-argument', 'invalidInput');
  return value;
}

async function deleteSlot(deps: Deps, me: Caller, eid: string, slotId: string): Promise<void> {
  if (slotId === FACULTY_SLOT_ID) fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    const slot = await getOrFail<StudentSlotDoc>(tx, db.doc(paths.slot(eid, slotId)));
    const queue = await getOrFail<QueueDoc>(tx, db.doc(paths.queue(eid, slotId)));
    if (slot.occupant || queue.booths.length + queue.waiting.length + queue.serving.length + queue.skipped.length > 0) {
      fail('failed-precondition', 'slotInUse');
    }
    const codesRef = db.doc(paths.secretCodes(eid));
    await getOrFail<SecretCodesDoc>(tx, codesRef);
    await rebuildBoard(tx, db, eid, event, now, new Map([[slotId, null]]));
    tx.update(codesRef, new FieldPath('slotCodes', slotId), FieldValue.delete(), 'updatedAt', Timestamp.fromDate(now));
    tx.delete(db.doc(paths.slot(eid, slotId)));
    tx.delete(db.doc(paths.queue(eid, slotId)));
    audit(tx, db, eid, event, me, 'slot.delete', slotId, {}, now);
  });
}

// ---------------------------------------------------------------------------
// A-05 当日の操作
// ---------------------------------------------------------------------------

async function withAudit(deps: Deps, me: Caller, eid: string, action: AuditAction, detail: AuditLogDoc['detail'] = {}): Promise<void> {
  const { db } = deps;
  const now = deps.now();
  const event = (await db.doc(paths.event(eid)).get()).data() as EventDoc | undefined;
  if (!event) return;
  const batch = db.batch();
  audit(batch, db, eid, event, me, action, eid, detail, now);
  await batch.commit();
}

/** 会場全体の受付の一時停止（列ごとの停止設定は再開後も残る） */
async function setGlobalPaused(deps: Deps, me: Caller, eid: string, paused: unknown): Promise<void> {
  if (typeof paused !== 'boolean') fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  await runTx(db, async (tx) => {
    const ref = db.doc(paths.event(eid));
    const event = await getOrFail<EventDoc>(tx, ref);
    assertNotPurged(event);
    if (event.paused === paused) return;
    const next: EventDoc = { ...event, paused, updatedAt: Timestamp.fromDate(now) };
    await rebuildBoard(tx, db, eid, next, now);
    tx.update(ref, { paused, updatedAt: next.updatedAt });
    audit(tx, db, eid, event, me, paused ? 'event.pause' : 'event.resume', eid, {}, now);
  });
}

/** PC で運用する教員ブースの番号の一覧。前後の空白を除き、形式・重複・件数を確かめる。単一型は受付（RECEPTION_BOOTH）の1つだけ */
function adminBoothsInput(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > MAX_ADMIN_BOOTHS) fail('invalid-argument', 'invalidInput');
  const out = v.map((b) => (typeof b === 'string' ? b.trim() : ''));
  if (out.some((b) => b !== RECEPTION_BOOTH && !BOOTH.test(b)) || new Set(out).size !== out.length) fail('invalid-argument', 'invalidInput');
  return out;
}

/** 列ごとの受付停止・上限・1組の目安（分）・PC 運用（学生枠は adminManaged、教員枠は adminBooths）の変更（管理者はどの列でも） */
async function updateSlotSettings(deps: Deps, me: Caller, eid: string, slotId: string, req: Extract<AdminRequest, { op: 'updateSlotSettings' }>): Promise<void> {
  const { paused, queueLimit, consultMinutes, adminManaged } = req;
  if (paused !== undefined && typeof paused !== 'boolean') fail('invalid-argument', 'invalidInput');
  if (adminManaged !== undefined && typeof adminManaged !== 'boolean') fail('invalid-argument', 'invalidInput');
  const adminBooths = adminBoothsInput(req.adminBooths);
  const errors: SlotRowError[] = [];
  const nextConsult = normalizeConsultMinutes(consultMinutes, 1, errors);
  if (errors.length > 0) fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    assertNotPurged(event);
    const slot = await getOrFail<SlotDoc>(tx, db.doc(paths.slot(eid, slotId)));
    const queue = await getOrFail<QueueDoc>(tx, db.doc(paths.queue(eid, slotId)));
    if (queueLimit !== undefined && !validQueueLimit(slot.kind, queueLimit)) fail('invalid-argument', 'invalidInput');
    // 学生枠は枠ごと（adminManaged）、教員枠はブース番号ごと（adminBooths）に PC で運用する
    if (adminManaged !== undefined && slot.kind !== 'student') fail('invalid-argument', 'invalidInput');
    if (adminBooths !== undefined && slot.kind !== 'faculty') fail('invalid-argument', 'invalidInput');
    const prevBooths = adminBoothsOf(slot);
    if (adminBooths !== undefined) {
      const added = adminBooths.filter((b) => !prevBooths.includes(b));
      const removed = prevBooths.filter((b) => !adminBooths.includes(b));
      const reception = isReceptionEvent(event);
      if (added.some((b) => (b === RECEPTION_BOOTH) !== reception)) fail('invalid-argument', 'invalidInput');
      // 受付は1台だけ。受付の端末が使っているあいだは PC に回せない（先に担当を外す）
      if (reception && added.length > 0 && queue.booths.length > 0) fail('failed-precondition', 'slotTaken');
      // 教員スタッフが使っているブース番号は PC に回せない
      if (added.some((b) => queue.booths.some((x) => x.booth === b))) fail('failed-precondition', 'boothTaken');
      // 本部が呼んだ方の対応が残っているブースは外せない（終えるか保留にしてから）
      if (removed.some((b) => queue.serving.some((s) => s.booth === b && s.staffUid === null))) fail('failed-precondition', 'busy');
    }
    const ts = Timestamp.fromDate(now);
    const prevConsult = slot.consultMinutes ?? null;
    const prevManaged = slot.kind === 'student' && slot.adminManaged === true;
    const next = {
      ...slot,
      ...(paused !== undefined ? { paused } : {}),
      ...(queueLimit !== undefined ? { queueLimit: queueLimit as number } : {}),
      ...(nextConsult !== undefined ? { consultMinutes: nextConsult } : {}),
      ...(adminManaged !== undefined ? { adminManaged } : {}),
      ...(adminBooths !== undefined ? { adminBooths } : {}),
      updatedAt: ts,
    } as SlotDoc;
    tx.update(db.doc(paths.slot(eid, slotId)), {
      paused: next.paused,
      queueLimit: next.queueLimit,
      consultMinutes: next.consultMinutes ?? null,
      ...(next.kind === 'student' ? { adminManaged: next.adminManaged === true } : {}),
      ...(adminBooths !== undefined ? { adminBooths } : {}),
      updatedAt: ts,
    });
    writeBoardSlot(tx, db, eid, slotId, event, next, queue, now);
    if (next.queueLimit !== slot.queueLimit) {
      audit(tx, db, eid, event, me, 'queueLimit.change', slotId, { from: slot.queueLimit, to: next.queueLimit }, now);
    }
    if (next.paused !== slot.paused) audit(tx, db, eid, event, me, 'slot.update', slotId, { paused: next.paused }, now);
    if ((next.consultMinutes ?? null) !== prevConsult) audit(tx, db, eid, event, me, 'slot.update', slotId, { consultMinutes: next.consultMinutes ?? null }, now);
    if (next.kind === 'student' && (next.adminManaged === true) !== prevManaged) {
      audit(tx, db, eid, event, me, 'slot.update', slotId, { adminManaged: next.adminManaged === true }, now);
    }
    if (adminBooths !== undefined && adminBooths.join('\n') !== prevBooths.join('\n')) {
      audit(tx, db, eid, event, me, 'slot.update', slotId, { adminBooths: adminBooths.join(',') }, now);
    }
  });
}

/**
 * 管理者が PC から列を操作する（呼出・開始・完了・保留・復帰）。相談員の端末と同じ処理（queueOps）を使い、
 * 管理者が呼んだ・開始した整理券は staffUid が null になる（占有中の相談員端末からも続きの操作ができる）。
 * 教員枠は PC で運用するブース（adminBooths）を booth で指定し、そのブースの分だけ操作する（1ブース1組）。
 * 操作のたびに auditLog に残す（個人情報は入れない）。
 */
async function queueAction(deps: Deps, me: Caller, req: Extract<AdminRequest, { op: 'queueAction' }>): Promise<CallNextResponse | undefined> {
  const eid = eidOf(req);
  const slotId = slotIdOf(req.slotId);
  const action = req.action;
  if (!(QUEUE_ACTIONS as readonly unknown[]).includes(action)) fail('invalid-argument', 'invalidInput');
  const ticketId = action === 'call' ? null : ticketIdOf(req);
  // 教員枠: 復帰以外はブース番号が必須
  const faculty = slotId === FACULTY_SLOT_ID;
  const input = typeof req.booth === 'string' ? req.booth.trim() : null;
  const { db } = deps;
  const now = deps.now();
  return runTx(db, async (tx) => {
    const l = await loadSlot(tx, db, eid, slotId);
    // 単一型はブースがなく、受付の1つだけ
    const reception = isReceptionEvent(l.event);
    const booth = reception ? RECEPTION_BOOTH : input;
    if (faculty && !reception && action !== 'return' && (booth === null || !BOOTH.test(booth))) fail('invalid-argument', 'invalidInput');
    if (l.slot.kind === 'faculty' && action !== 'return') {
      if (!adminBoothsOf(l.slot).includes(booth as string)) fail('failed-precondition', 'notAssigned');
      // そのブースの対応中だけを操作する（ほかのブース・教員の端末の方は触らない）
      if (ticketId !== null && l.queue.serving.find((s) => s.ticketId === ticketId)?.booth !== booth) fail('failed-precondition', 'invalidState');
    }
    const c: QueueTarget = { ...l, eid, slotId, booth: l.slot.kind === 'student' ? l.slot.location : booth };
    if (action !== 'call') requireStaffEvent(l.event);
    let number: number | null = null;
    let res: CallNextResponse | undefined;
    if (action === 'call') {
      res = await callNextOp(tx, db, c, null, now);
      number = res.number;
    } else {
      const id = ticketId as string;
      number = [...l.queue.serving, ...l.queue.skipped].find((e) => e.ticketId === id)?.number ?? null;
      if (action === 'start') await startConsultOp(tx, db, c, null, id, now);
      else if (action === 'complete') await completeConsultOp(tx, db, c, null, id, now);
      else if (action === 'hold') await skipTicketOp(tx, db, c, null, id, now);
      else await returnTicketOp(tx, db, c, id, now);
    }
    audit(tx, db, eid, l.event, me, 'queue.adminAction', slotId, { action, number, ...(l.slot.kind === 'faculty' && action !== 'return' ? { booth } : {}) }, now);
    return res;
  });
}

/**
 * 占有の強制解除（端末の故障・電池切れなど）。
 * 対応中の整理券は列に残し、staffUid を null にする。次にその列を担当したスタッフが引き継げる。
 */
async function forceRelease(deps: Deps, me: Caller, eid: string, slotId: string, staffUid: unknown): Promise<void> {
  if (typeof staffUid !== 'string' || staffUid === '' || staffUid.length > 128) fail('invalid-argument', 'invalidInput');
  const { db } = deps;
  const now = deps.now();
  await runTx(db, async (tx) => {
    const event = await getOrFail<EventDoc>(tx, db.doc(paths.event(eid)));
    const slot = await getOrFail<SlotDoc>(tx, db.doc(paths.slot(eid, slotId)));
    const queue = await getOrFail<QueueDoc>(tx, db.doc(paths.queue(eid, slotId)));
    const staffRef = db.doc(paths.staff(eid, staffUid));
    const staffSnap = await tx.get(staffRef);
    const ts = Timestamp.fromDate(now);

    const holds = slot.kind === 'student' ? slot.occupant?.uid === staffUid : queue.booths.some((b) => b.staffUid === staffUid);
    if (!holds) fail('failed-precondition', 'notAssigned');

    const orphaned = queue.serving.filter((s) => s.staffUid === staffUid);
    const nextQueue: QueueDoc = {
      ...queue,
      booths: queue.booths.filter((b) => b.staffUid !== staffUid),
      serving: queue.serving.map((s) => (s.staffUid === staffUid ? { ...s, staffUid: null } : s)),
      updatedAt: ts,
    };
    let nextSlot: SlotDoc = slot;
    if (slot.kind === 'student') {
      nextSlot = { ...slot, occupant: null, updatedAt: ts };
      tx.update(db.doc(paths.slot(eid, slotId)), { occupant: null, updatedAt: ts });
    }
    if (staffSnap.exists) {
      const staff = staffSnap.data() as StaffDoc;
      tx.update(staffRef, slot.kind === 'student' ? { slotId: staff.slotId === slotId ? null : staff.slotId } : { booth: null });
    }
    for (const s of orphaned) tx.update(db.doc(paths.ticket(eid, s.ticketId)), { staffUid: null });
    tx.set(db.doc(paths.queue(eid, slotId)), nextQueue);
    writeBoardSlot(tx, db, eid, slotId, event, nextSlot, nextQueue, now);
    audit(tx, db, eid, event, me, 'slot.forceRelease', slotId, { orphaned: orphaned.length }, now);
  });
}

// ---------------------------------------------------------------------------
// A-06 ダッシュボード・A-07 統計
// ---------------------------------------------------------------------------

/**
 * 発券の急増とみなす枚数（10分あたり）。会場が10分で対応できる組数の2倍で、小さい会場でも30枚までは鳴らさない。
 * 開場から20分は、待ち列が一斉に埋まるのが普通なので、列の上限の合計を足す
 */
export function issueSpikeThreshold(slots: Pick<BoardSlot, 'activeBooths' | 'avgConsultSeconds' | 'queueLimit'>[], opensAtMs: number, nowMs: number): number {
  const per10m = slots.reduce((n, s) => n + (s.activeBooths * 600) / Math.max(60, s.avgConsultSeconds), 0);
  const opening = nowMs < opensAtMs + 20 * 60_000;
  return Math.max(30, Math.ceil(per10m * 2)) + (opening ? slots.reduce((n, s) => n + s.queueLimit, 0) : 0);
}

/** コードの失敗の警告のしきい値（10分あたり） */
export const WARN = { staffFailuresLast10m: 10, entryFailuresLast10m: 30 } as const;

async function dashboard(deps: Deps, eid: string): Promise<DashboardResponse> {
  const { db } = deps;
  const now = deps.now();
  const since = Timestamp.fromMillis(now.getTime() - 10 * 60_000);
  // コードの失敗の記録は、受付中のイベントのあいだでは開場が最も早いイベント（anchor）にまとめて置く（event.findActiveEvents）。
  // 会場全体の数なので、受付中のどのイベントのダッシュボードにも同じ値を出す。受付中でないイベントは自分の記録を見る
  const active = await listActiveEvents(db);
  const limitsEid = active.some((a) => a.eid === eid) ? active[0]!.eid : eid;
  const [issued, limits, eventSnap, boardSnap] = await Promise.all([
    db.collection(paths.tickets(eid)).where('createdAt', '>=', since).count().get(),
    db.collection(`events/${limitsEid}/rateLimits`).get(),
    db.doc(paths.event(eid)).get(),
    db.doc(paths.board(eid)).get(),
  ]);
  const sum = { entryDevice: 0, entryIp: 0, staffDevice: 0, staffIp: 0 };
  for (const d of limits.docs) {
    const n = ((d.get('failures') as Timestamp[] | undefined) ?? []).filter((t) => t.toMillis() >= since.toMillis()).length;
    const scope = d.id.split('_')[0]!;
    if (Object.hasOwn(sum, scope)) sum[scope as keyof typeof sum] += n;
  }
  // 同じ失敗を端末と IP の両方に記録しているので、足さずに多いほうを使う（1台で続けて試すと、端末側は少ない上限で止まる）
  const entry = Math.max(sum.entryDevice, sum.entryIp);
  const staff = Math.max(sum.staffDevice, sum.staffIp);
  const res: DashboardResponse = {
    issuedLast10m: issued.data().count,
    entryFailuresLast10m: entry,
    staffFailuresLast10m: staff,
    warnings: [],
  };
  const event = eventSnap.data() as EventDoc | undefined;
  const slots = Object.values((boardSnap.data() as BoardDoc | undefined)?.slots ?? {});
  if (event && res.issuedLast10m >= issueSpikeThreshold(slots, event.opensAt.toMillis(), now.getTime())) res.warnings.push('issueSpike');
  if (staff >= WARN.staffFailuresLast10m) res.warnings.push('staffCodeFailures');
  if (entry >= WARN.entryFailuresLast10m) res.warnings.push('entryCodeFailures');
  return res;
}

async function previewStats(deps: Deps, eid: string): Promise<PreviewStatsResponse> {
  const { db } = deps;
  const event = (await db.doc(paths.event(eid)).get()).data() as EventDoc | undefined;
  if (!event) fail('not-found', 'notFound');
  const tickets = await db.collection(paths.tickets(eid)).get();
  return buildStats(event, tickets.docs.map((d) => d.data() as TicketDoc));
}

// ---------------------------------------------------------------------------
// ごみ箱を空にする
// ---------------------------------------------------------------------------

/**
 * ごみ箱に入れた（trashed）削除済み（purged）のイベントを、残っている統計ごと完全に消す。
 * アーカイブにある（ごみ箱に入れていない）イベントは消さない。
 * purged のイベントは閉場＋1時間の削除で整理券などはもう消えていて、残りは event と stats だけ。
 * 操作の記録はイベントごと消えるので、運営アカウントの記録（operatorAudit）に残す
 */
async function emptyTrash(deps: Deps, ctx: operators.OperatorContext): Promise<EmptyTrashResponse> {
  const { db } = deps;
  const now = deps.now();
  const snap = await db.collection('events').where('state', '==', 'purged').get();
  const docs = snap.docs.filter((d) => (d.data() as EventDoc).trashed === true);
  for (const d of docs) {
    await db.recursiveDelete(d.ref);
    const log: OperatorAuditDoc = { at: Timestamp.fromDate(now), actor: ctx.loginId, action: 'event_trash_delete', target: d.id, version: 0 };
    await db.collection(paths.operatorAudit).add(log);
  }
  return { deleted: docs.length };
}

// ---------------------------------------------------------------------------

export async function admin(deps: Deps, caller: Caller | null, req: AdminRequest): Promise<unknown> {
  if (!req || typeof req !== 'object' || typeof req.op !== 'string') fail('invalid-argument', 'invalidInput');
  const ctx = await operators.authorizeOperator(deps, caller, req.op);
  const me = caller as Caller;
  switch (req.op) {
    case 'me':
      return operators.me(ctx);
    case 'changePassword':
      return operators.changePassword(deps, ctx, req);
    case 'listOperators':
      return operators.listOperators(deps);
    case 'createOperator':
      return operators.createOperator(deps, ctx, req);
    case 'operatorAction':
      return operators.operatorAction(deps, ctx, req);
    case 'setOperatorRole':
      return operators.setOperatorRole(deps, ctx, req);
    case 'updateOperator':
      return operators.updateOperator(deps, ctx, req);
    case 'recordLogin':
      return withAudit(deps, me, eidOf(req), 'admin.login');
    case 'createEvent':
      return createEvent(deps, me, req.settings);
    case 'updateEvent':
      return updateEvent(deps, me, eidOf(req), req.settings);
    case 'setEventFolder':
      return setEventFolder(deps, me, eidOf(req), req.folder);
    case 'setEventTrashed':
      return setEventTrashed(deps, eidOf(req), req.trashed);
    case 'emptyTrash':
      return emptyTrash(deps, ctx);
    case 'viewCodes':
      return viewCodes(deps, me, eidOf(req));
    case 'reissueCode':
      return reissueCode(deps, me, eidOf(req), req.kind, req.slotId);
    case 'importSlots':
      return importSlots(deps, me, eidOf(req), req.csv);
    case 'upsertSlot':
      return upsertSlot(deps, me, eidOf(req), req.slot);
    case 'updateFacultyProfile':
      return updateFacultyProfile(deps, me, eidOf(req), req.profile);
    case 'deleteSlot':
      return deleteSlot(deps, me, eidOf(req), slotIdOf(req.slotId));
    case 'openEvent': {
      const eid = eidOf(req);
      if (await openEvent(deps.db, eid, deps.now())) await withAudit(deps, me, eid, 'event.open');
      return;
    }
    case 'closeEvent': {
      const eid = eidOf(req);
      if (await closeEvent(deps.db, eid, deps.now())) await withAudit(deps, me, eid, 'event.close');
      return;
    }
    case 'reopenEvent': {
      const eid = eidOf(req);
      const closesAt = parseTime(req.closesAt);
      await reopenEvent(deps.db, eid, closesAt, deps.now());
      await withAudit(deps, me, eid, 'event.reopen', { closesAt: closesAt.toDate().toISOString() });
      return;
    }
    case 'setGlobalPaused':
      return setGlobalPaused(deps, me, eidOf(req), req.paused);
    case 'updateSlotSettings':
      return updateSlotSettings(deps, me, eidOf(req), slotIdOf(req.slotId), req);
    case 'queueAction':
      return queueAction(deps, me, req);
    case 'forceRelease':
      return forceRelease(deps, me, eidOf(req), slotIdOf(req.slotId), req.staffUid);
    case 'dashboard':
      return dashboard(deps, eidOf(req));
    case 'previewStats':
      return previewStats(deps, eidOf(req));
    default:
      fail('invalid-argument', 'invalidInput');
  }
}
