// 単一型（職員個別相談）の受付方式: 受付の1台で操作し、相談開始で対応終了にする。職員の人数で呼べる組数と目安が決まる
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FACULTY_SLOT_ID,
  RECEPTION_BOOTH,
  entryUrl,
  estimateWaitMinutes,
  paths,
  staffLoginUrl,
  type BoardDoc,
  type EventDoc,
  type QueueDoc,
  type StaffDoc,
  type TicketDoc,
  type VisitorDoc,
} from '@nt/shared';
import { rebuildBoard } from '../../../functions/src/core/board.js';
import { admin } from '../../../functions/src/core/admin.js';
import * as staff from '../../../functions/src/core/staff.js';
import * as visitor from '../../../functions/src/core/visitor.js';
import {
  FACULTY_CODE,
  NOW,
  SLOT_CODES,
  adminCaller,
  anonymous,
  auth,
  clearFirestore,
  db,
  expectReason,
  makeDeps,
  read,
  seedEvent,
  seedOperator,
  seedVisitors,
  staffCaller,
  visitorCaller,
} from './fixture.js';

const deps = makeDeps();
const EID = 'e1';
const board = async () => (await read<BoardDoc>(paths.board(EID))).slots[FACULTY_SLOT_ID]!;
const queue = () => read<QueueDoc>(paths.queue(EID, FACULTY_SLOT_ID));

/** 実在する匿名ユーザーで受付のコードを使ってログインする */
async function login(uid: string) {
  await auth.createUser({ uid }).catch(() => {});
  await staff.staffLogin(deps, anonymous(uid), { code: FACULTY_CODE });
  return staffCaller(uid, 'faculty');
}
async function issue(...uids: string[]): Promise<string[]> {
  await seedVisitors(EID, uids);
  const ids: string[] = [];
  for (const uid of uids) {
    const r = await visitor.issueTicket(deps, visitorCaller(uid), { slotId: FACULTY_SLOT_ID, callName: uid, grade: null, themes: [], memo: '聞きたいこと' });
    ids.push(r.ticketId);
  }
  return ids;
}

beforeEach(async () => {
  await clearFirestore();
  await seedEvent({ studentSlots: [], facultyBooths: 0 });
  await db.doc(paths.event(EID)).update({ kind: 'single', staffCount: 2 });
  await db.runTransaction(async (tx) => rebuildBoard(tx, db, EID, (await tx.get(db.doc(paths.event(EID)))).data() as EventDoc, NOW));
});

describe('受付の端末', () => {
  it('コードでログインするとそのまま受付になり、職員の人数だけ案内できる', async () => {
    expect(await board()).toMatchObject({ status: 'preparing', activeBooths: 0 });
    await login('rc1');
    expect((await read<StaffDoc>(paths.staff(EID, 'rc1'))).booth).toBe(RECEPTION_BOOTH);
    expect((await queue()).booths).toEqual([{ staffUid: 'rc1', booth: RECEPTION_BOOTH }]);
    expect(await board()).toMatchObject({ status: 'accepting', activeBooths: 2, reception: true });
  });

  it('受付は1台だけ。2台目は操作できず、1台目がやめると代われる', async () => {
    const a = await login('rc1');
    const b = await login('rc2');
    expect((await read<StaffDoc>(paths.staff(EID, 'rc2'))).booth).toBeNull();
    await issue('v1');
    await expectReason(staff.callNext(deps, b), 'notAssigned');
    await expectReason(staff.setStaffCount(deps, b, { staffCount: 3 }), 'notAssigned');
    await expectReason(staff.setBooth(deps, b, { booth: 'S-1' }), 'slotTaken');
    await staff.releaseAssignment(deps, a);
    await staff.setBooth(deps, b, { booth: '' });
    expect((await queue()).booths).toEqual([{ staffUid: 'rc2', booth: RECEPTION_BOOTH }]);
    await staff.callNext(deps, b);
    await expectReason(staff.callNext(deps, a), 'notAssigned');
  });

  it('同じ端末で QR を読み直しても受付のまま', async () => {
    await login('rc1');
    await login('rc1');
    expect((await queue()).booths).toHaveLength(1);
  });
});

describe('別のイベントのスタッフコード', () => {
  it('受付を担当したままでは切り替えられず、やめると切り替えられる', async () => {
    const a = await login('rc1');
    await seedEvent({ eid: 'e2', studentSlots: [{ id: 's1', occupied: false }], facultyBooths: 0 });
    await db.doc(paths.secretCodes('e2')).update({ entryCode: '5921046', facultyCode: null });
    await expectReason(staff.staffLogin(deps, a, { code: SLOT_CODES.s1! }), 'alreadyAssigned');
    expect((await queue()).booths).toHaveLength(1);
    await staff.releaseAssignment(deps, a);
    await expect(staff.staffLogin(deps, a, { code: SLOT_CODES.s1! })).resolves.toMatchObject({ eid: 'e2', role: 'student', slotId: 's1' });
  });
});

describe('呼出と相談開始', () => {
  it('呼べるのは職員の人数まで。相談開始で対応終了になり、メモが消えて次を呼べる', async () => {
    const rc = await login('rc1');
    const [t1] = await issue('v1', 'v2', 'v3');
    await staff.callNext(deps, rc);
    await staff.callNext(deps, rc);
    await expectReason(staff.callNext(deps, rc), 'busy');

    await staff.startConsult(deps, rc, { ticketId: t1! });
    const t = await read<TicketDoc>(paths.ticket(EID, t1!));
    expect(t).toMatchObject({ state: 'completed', memo: null, startedAt: null, booth: RECEPTION_BOOTH });
    expect(t.completedAt).not.toBeNull();
    expect((await read<VisitorDoc>(paths.visitor(EID, 'v1'))).activeTicketId).toBeNull();
    const q = await queue();
    expect(q.serving).toHaveLength(1);
    expect(q.recentDurations).toEqual([]);
    await staff.callNext(deps, rc);
    // 相談を終えた方は、もう一度発券できる
    await visitor.issueTicket(deps, visitorCaller('v1'), { slotId: FACULTY_SLOT_ID, callName: 'v1', grade: null, themes: [], memo: null });
  });

  it('待っている方・保留の方はいきなり相談開始にできず、保留は列に戻して呼び直す', async () => {
    const rc = await login('rc1');
    const [t1] = await issue('v1');
    await expectReason(staff.startConsult(deps, rc, { ticketId: t1! }), 'invalidState');
    await staff.callNext(deps, rc);
    await staff.skipTicket(deps, rc, { ticketId: t1! });
    await expectReason(staff.startConsult(deps, rc, { ticketId: t1! }), 'invalidState');
    await expectReason(staff.returnTicket(deps, rc, { ticketId: t1!, startNow: true }), 'invalidInput');
    await staff.returnTicket(deps, rc, { ticketId: t1! });
    expect((await queue()).waiting.map((e) => e.ticketId)).toEqual([t1]);
  });
});

describe('職員の人数', () => {
  it('受付から変えられ、board に反映される。範囲外は断る', async () => {
    const rc = await login('rc1');
    await staff.setStaffCount(deps, rc, { staffCount: 6 });
    expect((await read<EventDoc>(paths.event(EID))).staffCount).toBe(6);
    expect((await board()).activeBooths).toBe(6);
    for (const bad of [0, 21, 1.5, '3', null]) await expectReason(staff.setStaffCount(deps, rc, { staffCount: bad as number }), 'invalidInput');
  });

  it('種類なしのイベントでは変えられない', async () => {
    await clearFirestore();
    await seedEvent({ studentSlots: [], facultyBooths: 0 });
    const rc = await login('rc1');
    await staff.setBooth(deps, rc, { booth: 'S-1' });
    await expectReason(staff.setStaffCount(deps, rc, { staffCount: 3 }), 'invalidInput');
  });

  it('管理者は作成・変更で決められる。ブース型には付けられない', async () => {
    await seedOperator();
    const op = adminCaller();
    const settings = { title: 'x', opensAt: '2027-04-20T01:00:00Z', closesAt: '2027-04-20T07:00:00Z', consultMinutes: 10, skipReturnMinutes: 10, themes: ['入試'] };
    const made = (await admin(deps, op, { op: 'createEvent', settings: { kind: 'single', ...settings } })) as { eid: string };
    expect((await read<EventDoc>(paths.event(made.eid))).staffCount).toBe(4);
    await expectReason(admin(deps, op, { op: 'createEvent', settings: { kind: 'booth', ...settings, staffCount: 3 } }), 'invalidInput');
    await login('rc1');
    await admin(deps, op, { op: 'updateEvent', eid: EID, settings: { staffCount: 5 } });
    expect((await board()).activeBooths).toBe(5);
  });

  it('待ち時間の目安は、職員が全員対応中とみなして人数で割る', async () => {
    await login('rc1');
    const b = await board();
    const sec = b.avgConsultSeconds / 60;
    expect(estimateWaitMinutes(b, 0)).toBeGreaterThan(0);
    expect(estimateWaitMinutes({ ...b, activeBooths: 4 }, 8)).toBeLessThan(estimateWaitMinutes({ ...b, activeBooths: 2 }, 8));
    expect(estimateWaitMinutes(b, 0)).toBeLessThanOrEqual(sec);
  });
});

describe('本部の PC での受付', () => {
  it('受付の端末がないときだけ引き受けられ、何組でも呼んで相談開始にできる', async () => {
    await seedOperator();
    const op = adminCaller();
    const rc = await login('rc1');
    const pcOn = { op: 'updateSlotSettings', eid: EID, slotId: FACULTY_SLOT_ID, adminBooths: [RECEPTION_BOOTH] } as const;
    await expectReason(admin(deps, op, pcOn), 'slotTaken');
    const [t1] = await issue('v1', 'v2');
    await staff.callNext(deps, rc);
    // 端末の故障: 強制解除すると、呼出中の方ごと PC に引き継げる
    await admin(deps, op, { op: 'forceRelease', eid: EID, slotId: FACULTY_SLOT_ID, staffUid: 'rc1' });
    await expectReason(staff.callNext(deps, rc), 'notAssigned');
    await admin(deps, op, pcOn);
    await expectReason(staff.setBooth(deps, rc, { booth: '' }), 'slotTaken');
    await admin(deps, op, { op: 'queueAction', eid: EID, slotId: FACULTY_SLOT_ID, action: 'call' });
    await admin(deps, op, { op: 'queueAction', eid: EID, slotId: FACULTY_SLOT_ID, action: 'start', ticketId: t1! });
    expect((await read<TicketDoc>(paths.ticket(EID, t1!))).state).toBe('completed');
    expect((await queue()).serving).toHaveLength(1);
  });

  it('ブース番号は使えない', async () => {
    await seedOperator();
    await expectReason(admin(deps, adminCaller(), { op: 'updateSlotSettings', eid: EID, slotId: FACULTY_SLOT_ID, adminBooths: ['S-1'] }), 'invalidInput');
  });
});

it('QR の URL は種類ごとに分かれ、スタッフ用は /staff になる', () => {
  const o = 'https://oc.example.ac.jp/';
  expect(entryUrl(o, '0384712', 'booth')).toBe('https://oc.example.ac.jp/student#code=0384712');
  expect(entryUrl(o, '0384712', 'single')).toBe('https://oc.example.ac.jp/office#code=0384712');
  expect(entryUrl(o, '0384712')).toBe('https://oc.example.ac.jp/#code=0384712');
  expect(staffLoginUrl(o, '03847125')).toBe('https://oc.example.ac.jp/staff#code=03847125');
  expect(staffLoginUrl(o)).toBe('https://oc.example.ac.jp/staff');
});
