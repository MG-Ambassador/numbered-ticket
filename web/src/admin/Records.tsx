// 記録と統計: 対応終了／保留中／保留後キャンセル／キャンセル の4つのリストと、統計（チップで切り替える）。
// 読み取り: タブを開いている間だけ、状態ごとに where('state'=='X') + number 降順 + 上限200件 の購読を4本（expired と canceled は
// 保留後かどうかをクライアントで振り分けるので2本）。onSnapshot は変わった分しか読まないので、開いている間の追加の読み取りは小さい。
import { useState } from 'react';
import { collection, limit, orderBy, query, where } from 'firebase/firestore';
import { FACULTY_SLOT_ID, formatDuration, paths, type SlotDoc, type TicketDoc, type TicketState } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useNow, useQuery, type Live } from '../lib/hooks';
import { Notice } from '../ui';
import { AIcon, type AIconName } from './AIcon';
import { studentName, studentNo, type Ticket } from './boothModel';
import { Chips } from './Chips';
import { BoothStats, Stats, type StatBooth } from './Stats';
import type { AdminEvent } from './Console';
import type { AdminSession } from './session';
import { useSnack } from './Snack';
import { formatClock } from './time';

const LIMIT = 200;

type ListId = 'completed' | 'holding' | 'afterHold' | 'canceled';
/** 画面の切り替え（URL の hash にも使う）。統計はこのチップから見る */
export type RecordsView = ListId | 'stats';
export const RECORDS_VIEWS: { id: RecordsView; label: string }[] = [
  { id: 'completed', label: '対応終了' },
  { id: 'holding', label: '保留中' },
  { id: 'afterHold', label: '保留後キャンセル' },
  { id: 'canceled', label: 'キャンセル' },
  { id: 'stats', label: '統計' },
];

const LISTS: { id: ListId; label: string; empty: string }[] = [
  { id: 'completed', label: '対応終了', empty: '対応を終えた方はまだいません。' },
  { id: 'holding', label: '保留中', empty: '保留中の方はいません。' },
  { id: 'afterHold', label: '保留後キャンセル', empty: '保留のあとにキャンセル・失効になった方はいません。' },
  { id: 'canceled', label: 'キャンセル', empty: 'キャンセルした方はいません。' },
];

function byState(db: AdminSession['db'], eid: string, state: TicketState) {
  return query(collection(db, paths.tickets(eid)), where('state', '==', state), orderBy('number', 'desc'), limit(LIMIT));
}

const at = (t: { toMillis(): number } | null | undefined) => (t ? formatClock(t.toMillis()) : '—');
const span = (from: { toMillis(): number } | null | undefined, to: { toMillis(): number } | null | undefined) =>
  from && to ? `${Math.max(0, Math.round((to.toMillis() - from.toMillis()) / 60_000))}分` : '—';

/** どのブースの記録か。学生は枠の ID、教員は教員相談のブース番号ごと（ブース未定は末尾が空） */
const boothKey = (t: Ticket) => (t.slotId === FACULTY_SLOT_ID ? `${FACULTY_SLOT_ID}:${t.booth ?? ''}` : t.slotId);

export function Records({ session, event, view, onView }: { session: AdminSession; event: AdminEvent; view: RecordsView; onView: (v: RecordsView) => void }) {
  const eid = event.id;
  const completed = useQuery<TicketDoc>(byState(session.db, eid, 'completed'), `a-rec-completed:${eid}`);
  const skipped = useQuery<TicketDoc>(byState(session.db, eid, 'skipped'), `a-rec-skipped:${eid}`);
  const expired = useQuery<TicketDoc>(byState(session.db, eid, 'expired'), `a-rec-expired:${eid}`);
  const canceled = useQuery<TicketDoc>(byState(session.db, eid, 'canceled'), `a-rec-canceled:${eid}`);
  const slots = useQuery<SlotDoc>(query(collection(session.db, paths.slots(eid)), orderBy('order')), `a-slots:${eid}`);
  const now = useNow(1000);
  const snack = useSnack();
  const list: ListId = view === 'stats' ? 'completed' : view;
  const [rb, setRb] = useState('all');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const rows = (l: Live<Ticket[]>): Ticket[] => (l.status === 'ok' ? l.data : []);
  const all: Record<ListId, Ticket[]> = {
    completed: rows(completed),
    holding: rows(skipped),
    // 保留を経てからの失効・キャンセル（skippedAt が残っている）
    afterHold: [...rows(expired), ...rows(canceled)].filter((t) => t.skippedAt != null).sort((a, b) => b.number - a.number),
    canceled: rows(canceled).filter((t) => t.skippedAt == null),
  };
  const slotList = slots.status === 'ok' ? slots.data : [];

  // ブースの一覧（学生は枠ごと、教員は記録に出てきたブース番号ごと）。件数は対応終了
  const boothList: StatBooth[] = [];
  for (const s of slotList) if (s.kind === 'student') boothList.push({ key: s.id, label: `${studentNo(s)} ${studentName(s)}`, done: 0 });
  const facultyKeys = new Set<string>();
  for (const l of Object.values(all)) for (const t of l) if (t.slotId === FACULTY_SLOT_ID) facultyKeys.add(boothKey(t));
  for (const k of [...facultyKeys].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }))) {
    const no = k.slice(FACULTY_SLOT_ID.length + 1);
    boothList.push({ key: k, label: no ? `${no} 教員相談` : '教員相談（ブース未定）', done: 0 });
  }
  for (const t of all.completed) {
    const b = boothList.find((x) => x.key === boothKey(t));
    if (b) b.done++;
  }
  const boothLabel = (t: Ticket) => boothList.find((x) => x.key === boothKey(t))?.label ?? t.slotId;
  const picked = boothList.find((b) => b.key === rb);
  const selected = picked ? rb : 'all';

  const lists = Object.fromEntries((Object.keys(all) as ListId[]).map((id) => [id, all[id].filter((t) => selected === 'all' || boothKey(t) === selected)])) as Record<ListId, Ticket[]>;
  const shown = lists[list];
  const loading = [completed, skipped, expired, canceled].some((l) => l.status === 'loading');
  const failed = [completed, skipped, expired, canceled].some((l) => l.status === 'error');
  const capped = [completed, skipped, expired, canceled].some((l) => l.status === 'ok' && l.data.length >= LIMIT);
  const count = (id: ListId) => {
    const n = lists[id].length;
    return n >= LIMIT && (id === 'completed' || id === 'holding') ? `${n}+` : String(n);
  };
  const canReturn = session.can('queue.operate') && event.state === 'open';

  // 集計（取れる値だけ）。保留から復帰 = 保留を経て対応終了まで進んだ件数（復帰後にまだ待っている方は数えない）
  const done = lists.completed;
  const consult = done.filter((t) => t.startedAt && t.completedAt).map((t) => t.completedAt!.toMillis() - t.startedAt!.toMillis());
  const avgConsult = consult.length ? Math.round(consult.reduce((a, b) => a + b, 0) / consult.length / 60_000) : null;
  const returned = done.filter((t) => t.skippedAt != null).length;
  const cancels = lists.canceled.length + lists.afterHold.length;

  async function back(t: Ticket) {
    setBusyId(t.id);
    setError(null);
    try {
      await session.api({ op: 'queueAction', eid, slotId: t.slotId, action: 'return', ticketId: t.id });
      snack(`No.${String(t.number).padStart(3, '0')} ${t.callName}さんを列に戻しました（番号順）`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  }

  const cur = LISTS.find((l) => l.id === list)!;
  const head2 = selected === 'all' ? 'すべてのブース' : picked!.label;
  const slotOf = (key: string) => slotList.find((s) => s.id === key);
  const pickedSlot = slotOf(selected);
  const kpis: [AIconName, string, string, string][] = [
    ['check', '対応終了', String(done.length), '件'],
    ['clock', '平均の相談時間', avgConsult === null ? '—' : String(avgConsult), '分'],
    ['back', '保留から復帰', String(returned), '件'],
    ['alert', 'キャンセル', String(cancels), '件'],
  ];

  return (
    <div className="split recs">
      <div>
        <label className="field rb-sel">
          <span className="ll">ブース</span>
          <select className="sel" value={selected} onChange={(e) => setRb(e.target.value)}>
            <option value="all">すべてのブース（{all.completed.length}件）</option>
            {boothList.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label}（{b.done}件）
              </option>
            ))}
          </select>
        </label>
        <div className="blist rb-list">
          {[{ key: 'all', label: 'すべてのブース', done: all.completed.length }, ...boothList].map((b) => (
            <button key={b.key} className="bi plain" aria-current={b.key === selected} onClick={() => setRb(b.key)}>
              <span className="tm nm">{b.label}</span>
              <span className="lm num">{b.done}件</span>
            </button>
          ))}
        </div>
      </div>

      <div>
        {error && (
          <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}
        {failed && (
          <Notice kind="warn" icon="alert">
            記録の一部を読み込めませんでした。ページを再読み込みしてください。
          </Notice>
        )}
        <div className="top" style={{ margin: '0 0 16px' }}>
          <h2 className="tl">{head2}</h2>
          {pickedSlot && <span className="lm soft">1組の目安 {pickedSlot.consultMinutes ?? event.consultMinutes}分</span>}
        </div>
        <div className="kpis auto tight" style={{ marginBottom: 16 }}>
          {kpis.map(([icon, l, v, u]) => (
            <div key={l} className="kpi">
              <div className="h">
                <AIcon name={icon} />
                <span className="ll">{l}</span>
              </div>
              <div>
                <span className="hm num">{v}</span> <span className="bm soft">{u}</span>
              </div>
            </div>
          ))}
        </div>
        <Chips
          label="記録の種類"
          items={RECORDS_VIEWS.map((l) => ({ id: l.id, label: l.label, count: l.id === 'stats' ? undefined : count(l.id) }))}
          value={view}
          onChange={onView}
        />
        {view === 'stats' ? (
          <div className="stack-w">
            <BoothStats selected={selected} booths={boothList} completed={lists.completed} onPick={setRb} />
            {selected === 'all' && <Stats session={session} event={event} />}
          </div>
        ) : (
          <section className="mcard flush">
            <div className="scroll">
              <table className="stack">
                <thead>
                  <tr>
                    <th scope="col">No.</th>
                    <th scope="col">呼び名</th>
                    {selected === 'all' && <th scope="col">ブース</th>}
                    <th scope="col">発券</th>
                    <th scope="col">呼出</th>
                    <th scope="col">保留</th>
                    <th scope="col">{list === 'completed' ? '終了' : list === 'holding' ? '復帰期限' : '終了・失効'}</th>
                    <th scope="col">待ち</th>
                    <th scope="col">相談</th>
                    <th scope="col">
                      <span className="sr-only">操作</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => {
                    const end = t.completedAt ?? t.canceledAt ?? t.expiredAt;
                    const left = t.returnDeadline ? t.returnDeadline.toMillis() - now : 0;
                    return (
                      <tr key={t.id}>
                        <th scope="row" className="num" data-l="No.">
                          {t.number}
                        </th>
                        <td data-l="呼び名">{t.callName}</td>
                        {selected === 'all' && <td data-l="ブース">{boothLabel(t)}</td>}
                        <td className="num" data-l="発券">{at(t.createdAt)}</td>
                        <td className="num" data-l="呼出">{at(t.calledAt)}</td>
                        <td className="num" data-l="保留">{at(t.skippedAt)}</td>
                        <td className="num" data-l={list === 'completed' ? '終了' : list === 'holding' ? '復帰期限' : '終了・失効'}>
                          {list === 'holding' ? (
                            <span>
                              {at(t.returnDeadline)}
                              <span className="sub" style={left <= 180_000 ? { color: 'var(--bad)' } : undefined}>
                                残り {formatDuration(left)}
                              </span>
                            </span>
                          ) : (
                            <span>
                              {at(end)}
                              {list === 'afterHold' && <span className="sub">{t.state === 'expired' ? '期限切れ' : 'キャンセル'}</span>}
                            </span>
                          )}
                        </td>
                        <td className="num" data-l="待ち">{span(t.createdAt, t.calledAt)}</td>
                        <td className="num" data-l="相談">{span(t.startedAt, t.completedAt)}</td>
                        <td>
                          {list === 'holding' && canReturn && t.slotId !== FACULTY_SLOT_ID && (
                            <button className="btn tonal" disabled={busyId === t.id || left <= 0} onClick={() => void back(t)}>
                              <AIcon name="back" />
                              復帰
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!loading && shown.length === 0 && (
              <p className="bm soft" style={{ margin: 0, padding: 24 }}>
                {cur.empty}
              </p>
            )}
            <p className="lm soft" style={{ margin: 0, padding: 24 }}>
              新しい順に最大 {LIMIT} 件まで表示します{capped ? '（上限に達している一覧があります）' : ''}。呼び名は閉場後に削除されます。保留中の復帰は学生ブースのみです。「保留から復帰」は、保留を経て対応を終えた件数です。
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
