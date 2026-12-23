// 受付中（scheduled / open）のイベントが複数あるときの、入場コード・スタッフコードの照合。
// 以前は開場時刻が最も早い1件だけと照合していたため、あとから開くイベント（ブース型と単一型を同じ日に並べたときなど）の
// 正しいコードが「入場コードが違います」になっていた。
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import { paths, type EventDoc, type SecretCodesDoc, type StaffDoc, type VisitorDoc } from '@nt/shared';
import * as admin from '../../../functions/src/core/admin.js';
import { normalizeCode } from '../../../functions/src/core/common.js';
import { listActiveEvents } from '../../../functions/src/core/event.js';
import * as staff from '../../../functions/src/core/staff.js';
import * as visitor from '../../../functions/src/core/visitor.js';
import {
  ENTRY_CODE,
  FACULTY_CODE,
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
} from './fixture.js';

const deps = makeDeps();
// Auth Emulator のユーザーは clearFirestore で消えないので、実行ごとに uid を変える
const RUN = Date.now();
const u = (name: string) => `${name}-${RUN}`;
async function user(name: string): Promise<string> {
  const uid = u(name);
  await auth.createUser({ uid });
  return uid;
}

// 2つ目のイベント（e2）のコード。e1（fixture の既定）とは先頭4桁も含めて重ならない
const E2_ENTRY = '5718296';
const E2_FACULTY = '29571836';
const E2_SLOT = '47281903';

/** e1: ブース型（開場が早い）、e2: 単一型（開場が遅い）を同時に受付中にする */
async function twoEvents(states: { e1?: EventDoc['state']; e2?: EventDoc['state'] } = {}) {
  await seedEvent({ eid: 'e1', state: states.e1 ?? 'open', studentSlots: [{ id: 's1', occupied: false }], facultyBooths: 0 });
  await db.doc(paths.event('e1')).update({ kind: 'booth' });
  await seedEvent({ eid: 'e2', state: states.e2 ?? 'open', studentSlots: [{ id: 'x1', occupied: false }], facultyBooths: 2 });
  await db.doc(paths.event('e2')).update({ kind: 'single', opensAt: Timestamp.fromDate(new Date('2027-03-20T01:30:00Z')) });
  await db.doc(paths.secretCodes('e2')).set({ entryCode: E2_ENTRY, facultyCode: E2_FACULTY, slotCodes: { x1: E2_SLOT }, updatedAt: Timestamp.fromDate(new Date()) });
}

beforeEach(async () => {
  await clearFirestore();
});

describe('入場コード: 受付中のイベントが複数あるとき', () => {
  it('開場が早いイベントのコードで入る（従来どおり）', async () => {
    await twoEvents();
    const uid = await user('v1');
    await expect(visitor.enterEvent(deps, anonymous(uid), { code: ENTRY_CODE })).resolves.toMatchObject({ eid: 'e1' });
    expect((await auth.getUser(uid)).customClaims).toEqual({ eid: 'e1', role: 'visitor' });
  });

  it('あとから開くイベントのコードでも入れ、そのイベントの入場記録・クレームになる', async () => {
    await twoEvents();
    const uid = await user('v2');
    await expect(visitor.enterEvent(deps, anonymous(uid), { code: E2_ENTRY })).resolves.toEqual({ eid: 'e2', kind: 'single', activeTicketId: null });
    expect((await auth.getUser(uid)).customClaims).toEqual({ eid: 'e2', role: 'visitor' });
    expect(await read<VisitorDoc>(paths.visitor('e2', uid))).toMatchObject({ activeTicketId: null });
    expect((await db.doc(paths.visitor('e1', uid)).get()).exists).toBe(false);
  });

  it('開場前（scheduled）のイベントのコードでも入れる', async () => {
    await twoEvents({ e1: 'open', e2: 'scheduled' });
    const uid = await user('v3');
    await expect(visitor.enterEvent(deps, anonymous(uid), { code: E2_ENTRY })).resolves.toMatchObject({ eid: 'e2' });
  });

  it('どのイベントのコードでもなければ wrongCode。5回まちがえると rateLimited（正しいコードなら入れる）', async () => {
    await twoEvents();
    const uid = await user('v4');
    for (let i = 0; i < 5; i++) await expectReason(visitor.enterEvent(deps, anonymous(uid, `198.51.100.${i}`), { code: '0000000' }), 'wrongCode');
    await expectReason(visitor.enterEvent(deps, anonymous(uid, '198.51.100.99'), { code: '0000000' }), 'rateLimited');
    await expect(visitor.enterEvent(deps, anonymous(uid, '198.51.100.99'), { code: E2_ENTRY })).resolves.toMatchObject({ eid: 'e2' });
    // 別の端末は影響を受けない
    const other = await user('v5');
    await expect(visitor.enterEvent(deps, anonymous(other, '192.0.2.5'), { code: E2_ENTRY })).resolves.toMatchObject({ eid: 'e2' });
  });

  it('正しいコードで入るときは、まちがえた回数に数えない（会場の Wi-Fi で大勢が同じ IP から入っても止まらない）', async () => {
    await twoEvents();
    for (let i = 0; i < 60; i++) {
      const uid = await user(`wifi${i}`);
      await visitor.enterEvent(deps, anonymous(uid, '192.0.2.77'), { code: i % 2 ? E2_ENTRY : ENTRY_CODE });
    }
  });

  it('閉場したイベントのコードでは入れない', async () => {
    await twoEvents({ e1: 'open', e2: 'closed' });
    await expectReason(visitor.enterEvent(deps, anonymous(u('v6')), { code: E2_ENTRY }), 'wrongCode');
  });

  it('別のイベントに入っていた端末が、新しいイベントのコードで入り直すと、クレームがそのイベントに変わる', async () => {
    await twoEvents();
    const uid = await user('v8');
    await visitor.enterEvent(deps, anonymous(uid), { code: ENTRY_CODE });
    const caller = { ...anonymous(uid), eid: 'e1', role: 'visitor' as const };
    await expect(visitor.enterEvent(deps, caller, { code: E2_ENTRY })).resolves.toMatchObject({ eid: 'e2' });
    expect((await auth.getUser(uid)).customClaims).toEqual({ eid: 'e2', role: 'visitor' });
  });

  it('全角数字・全角ハイフンのコードも受ける', async () => {
    await twoEvents();
    const uid = await user('v7');
    await expect(visitor.enterEvent(deps, anonymous(uid), { code: '５７１－８２９６' })).resolves.toMatchObject({ eid: 'e2' });
    expect(normalizeCode('０３８４７１２', 7)).toBe('0384712');
    expect(normalizeCode('038 4712', 7)).toBe('0384712');
    expect(normalizeCode('0384-7125', 8)).toBe('03847125');
    expect(normalizeCode('１２３４５６７８９', 8)).toBeNull();
    expect(normalizeCode('a'.repeat(1000), 7)).toBeNull();
  });
});

describe('スタッフコード: 受付中のイベントが複数あるとき', () => {
  it('あとから開くイベントの教員コード・学生枠コードでもログインでき、そのイベントのスタッフになる', async () => {
    await twoEvents();
    const f = await user('f1');
    await expect(staff.staffLogin(deps, anonymous(f), { code: E2_FACULTY })).resolves.toEqual({ eid: 'e2', role: 'faculty', slotId: null, booth: null });
    expect(await read<StaffDoc>(paths.staff('e2', f))).toMatchObject({ role: 'faculty' });
    expect((await auth.getUser(f)).customClaims).toEqual({ eid: 'e2', role: 'faculty' });
    const s = await user('s1');
    await expect(staff.staffLogin(deps, anonymous(s), { code: E2_SLOT })).resolves.toMatchObject({ eid: 'e2', role: 'student', slotId: 'x1' });
  });

  it('開場が早いイベントのコードは従来どおり', async () => {
    await twoEvents();
    const s = await user('s2');
    await expect(staff.staffLogin(deps, anonymous(s), { code: SLOT_CODES.s1! })).resolves.toMatchObject({ eid: 'e1', role: 'student', slotId: 's1' });
  });

  it('どのイベントのコードでもなければ wrongCode（入場コードをスタッフ画面に入れても通らない）', async () => {
    await twoEvents();
    const f = await user('f2');
    await expectReason(staff.staffLogin(deps, anonymous(f), { code: '00000000' }), 'wrongCode');
    await expectReason(staff.staffLogin(deps, anonymous(f), { code: E2_ENTRY }), 'wrongCode');
  });

  it('同じコードが2つのイベントにあっても、開場が早いほうに決まる（コードを重ねない運用の保険）', async () => {
    await twoEvents();
    await db.doc(paths.secretCodes('e2')).update({ facultyCode: FACULTY_CODE });
    const f = await user('f3');
    await expect(staff.staffLogin(deps, anonymous(f), { code: FACULTY_CODE })).resolves.toMatchObject({ eid: 'e1' });
  });
});

describe('受付中のイベントの一覧', () => {
  it('scheduled・open だけを、開場時刻の早い順に返す', async () => {
    await twoEvents({ e1: 'open', e2: 'scheduled' });
    await seedEvent({ eid: 'e3', state: 'closed' });
    expect((await listActiveEvents(db)).map((e) => e.eid)).toEqual(['e1', 'e2']);
  });
});

describe('新しいコードは、受付中のほかのイベントのコードと重ならない', () => {
  const settings = (title: string) => ({
    kind: 'single' as const,
    title,
    opensAt: '2027-03-20T05:00:00Z',
    closesAt: '2027-03-20T08:00:00Z',
    consultMinutes: 10,
    skipReturnMinutes: 10,
    themes: ['入試'],
  });

  it('otherActiveCodes は、自分以外の受付中イベントのコードだけを返す', async () => {
    await twoEvents({ e1: 'open', e2: 'open' });
    await seedEvent({ eid: 'e3', state: 'closed' });
    const codes = await db.runTransaction((tx) => admin.otherActiveCodes(tx, db, 'e2'));
    expect(new Set(codes)).toEqual(new Set([ENTRY_CODE, FACULTY_CODE, SLOT_CODES.s1!]));
    const none = await db.runTransaction((tx) => admin.otherActiveCodes(tx, db, null));
    expect(none).toContain(E2_ENTRY);
  });

  it('イベントを何件作っても、作ったコードの先頭4桁がほかの受付中イベントのコードと重ならない', async () => {
    await seedOperator('tester');
    const me = adminCaller('tester');
    await seedEvent({ eid: 'e1', state: 'open' });
    const used: string[] = [ENTRY_CODE, FACULTY_CODE, SLOT_CODES.s1!];
    for (let i = 0; i < 25; i++) {
      const { eid } = (await admin.admin(deps, me, { op: 'createEvent', settings: settings(`複数${i}`) })) as { eid: string };
      const codes = (await db.doc(paths.secretCodes(eid)).get()).data() as SecretCodesDoc;
      for (const code of [codes.entryCode, codes.facultyCode!]) {
        expect(used.map((c) => c.slice(0, 4))).not.toContain(code.slice(0, 4));
        used.push(code);
      }
    }
  });
});
