// A-05 当日の操作、A-06 ダッシュボード
import { useEffect, useState, type ReactNode } from 'react';
import { collection, orderBy, query } from 'firebase/firestore';
import {
  BOARD_STATUS_LABELS,
  DEFAULTS,
  FACULTY_SLOT_ID,
  paths,
  type BoardDoc,
  type DashboardResponse,
  type QueueDoc,
  type SlotDoc,
  type StaffDoc,
} from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useDoc, useNow, useQuery } from '../lib/hooks';
import { Icon, Notice, StatusChip, Switch } from '../ui';
import { EVENT_STATE_LABELS, type AdminEvent } from './Console';
import { useConfirm } from './Confirm';
import { RuntimeStatusBar } from './RuntimeStatusBar';
import type { AdminSession } from './session';
import { formatClock, formatJst } from './time';

const WARNING_TEXT: Record<DashboardResponse['warnings'][number], string> = {
  issueSpike: '発券が急に増えています。入場コードが会場の外に広まっていないか確かめてください（「コード」で再発行できます）。',
  staffCodeFailures: 'スタッフコードの入力の失敗が増えています。',
  entryCodeFailures: '入場コードの入力の失敗が増えています。',
};
const WARNING_TITLE: Record<DashboardResponse['warnings'][number], string> = {
  issueSpike: '発券が急に増えています',
  staffCodeFailures: 'スタッフコードの入力の失敗が増えています',
  entryCodeFailures: '入場コードの入力の失敗が増えています',
};
/** スタッフの生存確認がこれより古ければ注意（画面は1分ごとに送る） */
const STALE_MS = 3 * 60_000;

export function Today({
  session,
  event,
  onAttention,
  onGo,
}: {
  session: AdminSession;
  event: AdminEvent;
  /** 要対応の件数（サイドバーのバッジ用）。画面を離れると 0 を返す */
  onAttention?: (count: number) => void;
  onGo?: (tab: 'codes') => void;
}) {
  const eid = event.id;
  const board = useDoc<BoardDoc>(session.db, paths.board(eid));
  const slots = useQuery<SlotDoc>(query(collection(session.db, paths.slots(eid)), orderBy('order')), `a-slots:${eid}`);
  const queues = useQuery<QueueDoc>(collection(session.db, `events/${eid}/queues`), `a-queues:${eid}`);
  const staff = useQuery<StaffDoc>(collection(session.db, `events/${eid}/staff`), `a-staff:${eid}`);
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, element } = useConfirm();
  const now = useNow(10_000);

  // A-06: 直近10分の発券数・失敗数。30秒ごとに取り直す
  useEffect(() => {
    let alive = true;
    const load = () =>
      session.api<DashboardResponse>({ op: 'dashboard', eid }).then(
        (d) => alive && setDash(d),
        (e) => alive && setError(errorMessage(e)),
      );
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [session, eid]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const b = board.status === 'ok' ? board.data : null;
  const qById = new Map(queues.status === 'ok' ? queues.data.map((q) => [q.id, q]) : []);
  const staffById = new Map(staff.status === 'ok' ? staff.data.map((s) => [s.id, s]) : []);
  const slotList = slots.status === 'ok' ? slots.data : [];
  const totalWaiting = b ? Object.values(b.slots).reduce((n, s) => n + s.waitingNumbers.length, 0) : 0;
  const totalServing = b ? Object.values(b.slots).reduce((n, s) => n + s.servingNumbers.length, 0) : 0;

  function staffLabel(uid: string): { text: string; stale: boolean } {
    const s = staffById.get(uid);
    if (!s) return { text: '記録なし', stale: true };
    const ago = now - s.lastSeenAt.toMillis();
    return { text: `最終確認 ${formatClock(s.lastSeenAt.toMillis())}`, stale: ago > STALE_MS };
  }

  function forceRelease(slotId: string, staffUid: string, label: string) {
    confirm({
      title: `${label} の担当を外しますか`,
      body: '端末の故障や電池切れのときに使います。対応中の方は列に残り、次にこの列を担当したスタッフが引き継げます。外されたスタッフの端末では操作できなくなります。',
      confirmLabel: '担当を外す',
      danger: true,
      run: () => act(() => session.api({ op: 'forceRelease', eid, slotId, staffUid })),
    });
  }

  // ---- 要対応（今の購読と dashboard の結果だけから作る） ----
  const live = event.state === 'scheduled' || event.state === 'open';
  const slotName = (s: SlotDoc & { id: string }) => (s.kind === 'student' ? `${s.location ?? ''} ${s.profile.nickname}`.trim() : '教員相談');
  const attention: Attention[] = [];
  if (event.paused && live) {
    attention.push({
      key: 'global',
      tag: { kind: 'change', text: '停止中' },
      title: '会場全体の受付を一時停止しています',
      detail: '新しい整理券は出ません。並んでいる方はそのまま呼べます。',
      ops: session.can('event.operate') ? (
        <button className="btn sm" onClick={() => setGlobalPaused(false)}>
          再開する
        </button>
      ) : null,
    });
  }
  for (const w of dash?.warnings ?? []) {
    attention.push({
      key: `w-${w}`,
      tag: { kind: 'urgent', text: '注意' },
      title: WARNING_TITLE[w],
      detail: WARNING_TEXT[w],
      ops:
        w === 'issueSpike' && session.can('codes.manage') ? (
          <button className="btn2 sm" onClick={() => onGo?.('codes')}>
            コードを開く
          </button>
        ) : null,
    });
  }
  for (const s of slotList) {
    const q = qById.get(s.id);
    const name = slotName(s);
    for (const booth of q?.booths ?? []) {
      const st = staffLabel(booth.staffUid);
      if (!st.stale) continue;
      const label = s.id === FACULTY_SLOT_ID ? `${name} ブース ${booth.booth ?? '?'}` : name;
      attention.push({
        key: `stale-${s.id}-${booth.staffUid}`,
        tag: { kind: 'urgent', text: '端末の応答なし' },
        title: `${label} の担当の端末から3分以上応答がありません`,
        detail: `${st.text}。端末が閉じている・電池が切れている可能性があります。`,
        ops: session.can('event.operate') ? (
          <button className="btn2 sm" onClick={() => forceRelease(s.id, booth.staffUid, label)}>
            担当を外す
          </button>
        ) : null,
      });
    }
  }
  for (const s of slotList) {
    const bs = b?.slots[s.id];
    if (!bs || bs.status !== 'paused' || bs.pauseReason !== 'limit') continue;
    const name = slotName(s);
    const range = s.kind === 'faculty' ? DEFAULTS.facultyQueueLimit : DEFAULTS.studentQueueLimit;
    const waiting = bs.waitingNumbers.length;
    attention.push({
      key: `limit-${s.id}`,
      tag: { kind: 'change', text: '上限' },
      title: `${name} が上限に届き、受付が止まっています`,
      detail: '待ちが減ると自動で受付に戻ります。',
      ack: { text: `待ち ${waiting} / ${s.queueLimit}組`, ratio: s.queueLimit ? waiting / s.queueLimit : 1, label: `上限${s.queueLimit}組のうち${waiting}組が待っています` },
      ops:
        s.queueLimit + range.step <= range.max ? (
          <button className="btn2 sm" onClick={() => act(() => session.api({ op: 'updateSlotSettings', eid, slotId: s.id, queueLimit: s.queueLimit + range.step }))}>
            上限を {s.queueLimit + range.step}組にする
          </button>
        ) : null,
    });
  }
  if (event.state === 'open') {
    // 開場直後はどの列も担当がいないことが多いので、1行にまとめる
    const nobody = slotList.filter((s) => (qById.get(s.id)?.booths ?? []).length === 0);
    if (nobody.length > 0) {
      const waiting = nobody.reduce((n, s) => n + (b?.slots[s.id]?.waitingNumbers.length ?? 0), 0);
      attention.push({
        key: 'nobody',
        tag: { kind: 'normal', text: '担当なし' },
        title: nobody.length === 1 ? `${slotName(nobody[0]!)} に担当がいません` : `担当がいない列が ${nobody.length}列あります`,
        detail: `${nobody.length > 1 ? `${nobody.map(slotName).join('、')}。` : ''}スタッフがその枠のコードでログインすると、受付が始まります。`,
        ack: waiting > 0 ? { text: `待ち ${waiting}組` } : undefined,
      });
    }
  }

  const count = attention.length;
  useEffect(() => {
    onAttention?.(count);
  }, [count, onAttention]);
  useEffect(() => () => onAttention?.(0), [onAttention]);

  function setGlobalPaused(paused: boolean) {
    confirm({
      title: paused ? '会場全体の受付を止めますか' : '会場全体の受付を再開しますか',
      body: paused ? 'すべての列で新しい整理券の受付を止めます。' : 'すべての列で受付を再開します（列ごとに止めている列は止まったまま）。',
      confirmLabel: paused ? '一時停止する' : '再開する',
      danger: paused,
      run: () => act(() => session.api({ op: 'setGlobalPaused', eid, paused })),
    });
  }

  return (
    <>
      {element}
      {error && (
        <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}

      <section className="adm-card hero" aria-labelledby="todo-h">
        <div className="adm-card-head">
          <h2 id="todo-h">
            <span className="mark">要対応</span>　<span className="num">{count}</span>件
          </h2>
          <span className="small">解消すると自動で消えます</span>
        </div>
        {count === 0 ? (
          <div className="adm-empty">
            <Icon name="check" size={18} />
            いま対応が必要なことはありません
          </div>
        ) : (
          attention.map((a) => (
            <div key={a.key} className="adm-alert">
              <div className="adm-alert__main">
                <span>
                  <span className={`adm-tag adm-tag--${a.tag.kind}`}>{a.tag.text}</span>
                </span>
                <span className="adm-alert__title">{a.title}</span>
                <span className="small">{a.detail}</span>
              </div>
              {a.ack && (
                <div className="adm-alert__ack">
                  <span className="small num">{a.ack.text}</span>
                  {a.ack.ratio !== undefined && (
                    <div className="adm-bar" role="img" aria-label={a.ack.label}>
                      <span style={{ width: `${Math.min(100, Math.round(a.ack.ratio * 100))}%` }} />
                    </div>
                  )}
                </div>
              )}
              {a.ops && <div className="adm-alert__ops">{a.ops}</div>}
            </div>
          ))
        )}
      </section>

      <section className="adm-card adm-kpi" aria-label="いまの数字">
        <div className="adm-metrics">
          <div className="adm-metric">
            <span className="small">待ち</span>
            <b>
              {totalWaiting}
              <small>組</small>
            </b>
          </div>
          <div className="adm-metric">
            <span className="small">呼出・相談中</span>
            <b>
              {totalServing}
              <small>組</small>
            </b>
          </div>
          <div className="adm-metric">
            <span className="small">直近10分の発券</span>
            <b>
              {dash ? dash.issuedLast10m : '—'}
              <small>件</small>
            </b>
          </div>
          <div className="adm-metric">
            <span className="small">入場コードの失敗</span>
            <b>
              {dash ? dash.entryFailuresLast10m : '—'}
              <small>件</small>
            </b>
          </div>
          <div className="adm-metric">
            <span className="small">スタッフコードの失敗</span>
            <b>
              {dash ? dash.staffFailuresLast10m : '—'}
              <small>件</small>
            </b>
          </div>
        </div>
      </section>

      <div className="adm-split">
      <section className="adm-card adm-split__main" aria-labelledby="slots-h">
        <div className="adm-card-head">
          <h2 id="slots-h">列ごとの状態</h2>
          <span className="small num">
            {slotList.length}列 · 待ち {totalWaiting}組 · 対応中 {totalServing}組
          </span>
        </div>
        <div className="adm-scroll">
          <table className="adm-tbl">
            <thead>
              <tr>
                <th scope="col">枠</th>
                <th scope="col">状態</th>
                <th scope="col">待ち / 上限</th>
                <th scope="col">対応中</th>
                <th scope="col">担当</th>
                <th scope="col">受付停止</th>
              </tr>
            </thead>
            <tbody>
              {slotList.map((s) => {
                const bs = b?.slots[s.id];
                const q = qById.get(s.id);
                const range = s.kind === 'faculty' ? DEFAULTS.facultyQueueLimit : DEFAULTS.studentQueueLimit;
                const name = slotName(s);
                return (
                  <tr key={s.id}>
                    <td>
                      <span style={{ fontWeight: 500 }}>{s.kind === 'student' ? s.profile.nickname : '教員相談'}</span>
                      <span className="adm-sub">{s.kind === 'student' ? [s.location, s.profile.department].filter(Boolean).join(' · ') : `ブース ${(q?.booths ?? []).length}か所`}</span>
                    </td>
                    <td>
                      {bs ? <StatusChip slot={bs} /> : '—'}
                      {bs?.status === 'paused' && bs.pauseReason && (
                        <span className="adm-sub">{bs.pauseReason === 'global' ? '全体停止' : bs.pauseReason === 'limit' ? '上限到達' : '担当の停止'}</span>
                      )}
                    </td>
                    <td>
                      <span className="row" style={{ gap: 6 }}>
                        <button
                          className="icon-btn"
                          aria-label={`${name} の上限を減らす`}
                          disabled={s.queueLimit <= range.min}
                          onClick={() => act(() => session.api({ op: 'updateSlotSettings', eid, slotId: s.id, queueLimit: s.queueLimit - range.step }))}
                        >
                          <Icon name="minus" size={16} />
                        </button>
                        <span className="num" style={{ minWidth: 56, textAlign: 'center' }}>
                          {bs?.waitingNumbers.length ?? 0} / {s.queueLimit}
                        </span>
                        <button
                          className="icon-btn"
                          aria-label={`${name} の上限を増やす`}
                          disabled={s.queueLimit >= range.max}
                          onClick={() => act(() => session.api({ op: 'updateSlotSettings', eid, slotId: s.id, queueLimit: s.queueLimit + range.step }))}
                        >
                          <Icon name="plus" size={16} />
                        </button>
                      </span>
                    </td>
                    <td className="num">{bs?.servingNumbers.map((n) => `No.${n}`).join('、') || '—'}</td>
                    <td>
                      {(q?.booths ?? []).length === 0 && <span className="small">なし</span>}
                      {(q?.booths ?? []).map((booth) => {
                        const st = staffLabel(booth.staffUid);
                        const label = s.id === FACULTY_SLOT_ID ? `ブース ${booth.booth ?? '?'}` : name;
                        return (
                          <div key={booth.staffUid} className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                            {s.id === FACULTY_SLOT_ID && <span>ブース {booth.booth}</span>}
                            <span className={`small${st.stale ? ' warn-text' : ''}`}>{st.text}</span>
                            {session.can('event.operate') && (
                              <button className="quiet" onClick={() => forceRelease(s.id, booth.staffUid, label)}>
                                強制解除
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </td>
                    <td>
                      <Switch
                        label={`${name} の受付を一時停止する`}
                        checked={s.paused}
                        onChange={(paused) => act(() => session.api({ op: 'updateSlotSettings', eid, slotId: s.id, paused }))}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="adm-foot">
          <span>
            状態の文言は来場者の一覧と同じです（{Object.values(BOARD_STATUS_LABELS).join('・')}）。最終確認が3分より古い担当は、端末が閉じている可能性があります。
          </span>
        </div>
      </section>

      <div className="adm-split__side">
        <section className="adm-card" aria-labelledby="ev-h">
          <div className="adm-card-head">
            <h2 id="ev-h">会場の受付</h2>
            <span className={`adm-state adm-state--${event.state}`}>{event.paused && live ? '一時停止中' : EVENT_STATE_LABELS[event.state]}</span>
          </div>
          <dl className="adm-dl">
            <div>
              <dt>開場</dt>
              <dd className="num">{formatJst(event.opensAt.toMillis())}</dd>
            </div>
            <div>
              <dt>閉場</dt>
              <dd className="num">{formatJst(event.closesAt.toMillis())}</dd>
            </div>
          </dl>
          {session.can('event.operate') && live && (
            <>
              <div className="adm-sec">
                <div className="row" style={{ justifyContent: 'space-between', gap: 16, alignItems: 'flex-start' }}>
                  <span className="col" style={{ gap: 2 }}>
                    <span style={{ fontSize: 15, fontWeight: 500 }}>全体を一時停止</span>
                    <span className="small">並んでいる方はそのまま呼べます。</span>
                  </span>
                  <Switch label="会場全体の受付を一時停止する" checked={event.paused} onChange={setGlobalPaused} />
                </div>
              </div>
              <div className="adm-sec adm-sec--ops">
                {event.state === 'scheduled' && (
                  <button
                    className="btn"
                    onClick={() =>
                      confirm({
                        title: '開場しますか',
                        body: '開場時刻を待たずに受付を始めます。来場者が一覧を見られるようになり、スタッフが呼び出せるようになります。',
                        confirmLabel: '開場する',
                        run: () => act(() => session.api({ op: 'openEvent', eid })),
                      })
                    }
                  >
                    いま開場する
                  </button>
                )}
                <button
                  className="btn2 danger"
                  onClick={() =>
                    confirm({
                      title: '閉場しますか',
                      body: '残っている整理券をすべて無効にし、問診メモを消します。元に戻せません。閉場の1時間後に統計を残して削除します。',
                      confirmLabel: '閉場する',
                      danger: true,
                      run: () => act(() => session.api({ op: 'closeEvent', eid })),
                    })
                  }
                >
                  いま閉場する
                </button>
              </div>
            </>
          )}
        </section>
        <RuntimeStatusBar session={session} />
      </div>
      </div>
    </>
  );
}

interface Attention {
  key: string;
  tag: { kind: 'change' | 'urgent' | 'normal' | 'ok'; text: string };
  title: string;
  detail: string;
  ack?: { text: string; ratio?: number; label?: string };
  ops?: ReactNode;
}
