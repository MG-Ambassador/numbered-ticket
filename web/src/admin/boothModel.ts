// ブースの見せ方を1か所にまとめる（ダッシュボード・ブースの操作・記録で同じ名前・同じ状態にするため）。
// 学生ブース = 枠1つ。教員ブース = 教員相談の列（全学で1つ）を受け持つブース番号ごと
// （ログインしている教員スタッフのブースと、本部の PC で運用するブース adminBooths）。
import { FACULTY_SLOT_ID, type QueueDoc, type QueueEntry, type ServingEntry, type SkippedEntry, type SlotDoc, type StudentSlotDoc, type TicketDoc } from '@nt/shared';

export type Student = StudentSlotDoc & { id: string };
export type Ticket = TicketDoc & { id: string };

/** 学生ブースの表示名は「学科＋名前」。番号（location）は別の要素で出す */
export const studentName = (s: Pick<StudentSlotDoc, 'profile'>): string => `${s.profile.department} ${s.profile.nickname}`.trim();
export const studentNo = (s: Pick<StudentSlotDoc, 'location'>): string => s.location ?? '—';

export type Operator = 'staff' | 'pc' | 'none';
/** 誰が操作しているか */
export const OPERATOR_LABELS: Record<Operator, string> = { staff: 'ブースで操作', pc: '本部が PC で運用', none: '未ログイン' };
export type BoothState = 'calling' | 'talk' | 'idle' | 'none';

export interface BoothView {
  /** 画面の中での ID。学生は枠の ID、教員は `${FACULTY_SLOT_ID}:${ブース番号}`（ブースが無いときは末尾が空） */
  key: string;
  kind: 'student' | 'faculty';
  slotId: string;
  /** 番号（学生は位置、教員は S-1 など） */
  no: string;
  name: string;
  operator: Operator;
  state: BoothState;
  serving: ServingEntry | null;
  waiting: QueueEntry[];
  held: SkippedEntry[];
  /** 1組あたりの相談時間の目安（分） */
  consultMin: number;
  slot: SlotDoc & { id: string };
  queue: QueueDoc | null;
  /** 教員ブース: 担当の端末（スタッフの uid）。PC で運用するブースには無い */
  deviceUid?: string;
  /** 教員ブース: ブース番号（ブースが無い「未ログイン」の1件は null） */
  booth?: string | null;
}

export const isStudentView = (b: BoothView): b is BoothView & { slot: Student } => b.kind === 'student';

const byBooth = (a: string, b: string) => a.localeCompare(b, 'ja', { numeric: true });

export function buildBooths(slots: (SlotDoc & { id: string })[], queues: Map<string, QueueDoc>, eventConsultMinutes: number): BoothView[] {
  const out: BoothView[] = [];
  for (const s of slots) {
    const q = queues.get(s.id) ?? null;
    const consultMin = s.consultMinutes ?? eventConsultMinutes;
    if (s.kind === 'student') {
      const operator: Operator = s.adminManaged === true ? 'pc' : (q?.booths.length ?? 0) > 0 || s.occupant ? 'staff' : 'none';
      const serving = q?.serving[0] ?? null;
      const state: BoothState = operator === 'none' ? 'none' : serving ? (serving.state === 'calling' ? 'calling' : 'talk') : 'idle';
      out.push({
        key: s.id,
        kind: 'student',
        slotId: s.id,
        no: studentNo(s),
        name: studentName(s),
        operator,
        state,
        serving,
        waiting: q?.waiting ?? [],
        held: q?.skipped ?? [],
        consultMin,
        slot: s,
        queue: q,
      });
      continue;
    }
    // 教員相談: 教員スタッフのブースと PC で運用するブースごと。どちらも無ければ「未ログイン」の1件
    const booths: { booth: string | null; staffUid?: string }[] = [
      ...(q?.booths ?? []).map((b) => ({ booth: b.booth, staffUid: b.staffUid })),
      ...(s.adminBooths ?? []).map((b) => ({ booth: b })),
    ].sort((a, b) => byBooth(a.booth ?? '', b.booth ?? ''));
    if (booths.length === 0) {
      out.push({ key: `${FACULTY_SLOT_ID}:`, kind: 'faculty', slotId: s.id, no: '—', name: '教員相談', operator: 'none', state: 'none', serving: null, waiting: q?.waiting ?? [], held: [], consultMin, slot: s, queue: q, booth: null });
      continue;
    }
    for (const b of booths) {
      const pc = b.staffUid === undefined;
      const serving = q?.serving.find((e) => e.booth === b.booth) ?? null;
      out.push({
        key: `${FACULTY_SLOT_ID}:${b.booth ?? ''}`,
        kind: 'faculty',
        slotId: s.id,
        no: b.booth ?? '?',
        name: '教員相談',
        operator: pc ? 'pc' : 'staff',
        state: serving ? (serving.state === 'calling' ? 'calling' : 'talk') : 'idle',
        serving,
        waiting: q?.waiting ?? [],
        held: [],
        consultMin,
        slot: s,
        queue: q,
        ...(pc ? {} : { deviceUid: b.staffUid }),
        booth: b.booth,
      });
    }
  }
  return out;
}

/** 待ち時間の目安（分）。学生は列の長さ × 目安、教員は担当ブースの数で割る */
export function estimateWaitMinutes(b: BoothView): number {
  const n = b.waiting.length;
  if (n === 0) return 0;
  if (b.kind === 'faculty') {
    const active = (b.queue?.booths.length ?? 0) + (b.slot.kind === 'faculty' ? (b.slot.adminBooths?.length ?? 0) : 0);
    return Math.ceil(n / Math.max(1, active)) * b.consultMin;
  }
  return n * b.consultMin;
}

/** 「No.012」の形 */
export const ticketNo = (n: number): string => `No.${String(n).padStart(3, '0')}`;
