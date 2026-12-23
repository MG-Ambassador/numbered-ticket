// A-05 当日の操作、A-06 ダッシュボード。上から「警告」→墨色のヒーロー→4つの数字→（ブース盤 ｜ 会場の受付・システムの状態）
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { collection, getCountFromServer, orderBy, query, where } from 'firebase/firestore';
import {
  ACTIVE_TICKET_STATES,
  DEFAULTS,
  FACULTY_SLOT_ID,
  consultWarnMinutes,
  estimateWaitMinutes,
  paths,
  staffCountOf,
  type BoardDoc,
  type DashboardResponse,
  type QueueDoc,
  type SlotDoc,
  type StaffDoc,
  type TicketDoc,
} from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useDoc, useNow, useQuery } from '../lib/hooks';
import { Notice, Switch } from '../ui';
import { AIcon, Badge, Pill } from './AIcon';
import { buildBooths, isStudentView, operatorLabel, ticketNo, type BoothView } from './boothModel';
import { EVENT_STATE_LABELS, type AdminEvent } from './Console';
import type { GoFn } from './routes';
import { useConfirm } from './Confirm';
import { SystemStatusCard } from './RuntimeStatusBar';
import type { AdminSession } from './session';
import { useSnack } from './Snack';
import { formatClock, formatJst } from './time';
import { usePhone } from './usePhone';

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
/** 人の印を並べる上限（職員相談の列は最大80組になるので、超えた分は数字で示す） */
const MARKS_MAX = 24;

export function Today({
  session,
  event,
  onAttention,
  onGo,
}: {
  session: AdminSession;
  event: AdminEvent;
  /** 要対応の件数（ナビのバッジ用）。画面を離れると 0 を返す */
  onAttention?: (count: number) => void;
  onGo?: GoFn;
}) {
  const eid = event.id;
  const board = useDoc<BoardDoc>(session.db, paths.board(eid));
  const slots = useQuery<SlotDoc>(query(collection(session.db, paths.slots(eid)), orderBy('order')), `a-slots:${eid}`);
  const queues = useQuery<QueueDoc>(collection(session.db, `events/${eid}/queues`), `a-queues:${eid}`);
  const staff = useQuery<StaffDoc>(collection(session.db, `events/${eid}/staff`), `a-staff:${eid}`);
  // 「いまの方」の呼び名用。有効な整理券だけ（ブースの画面と同じ1クエリ）。読めなくても番号は出せる
  const tickets = useQuery<TicketDoc>(
    query(collection(session.db, paths.tickets(eid)), where('state', 'in', [...ACTIVE_TICKET_STATES])),
    `a-tickets-active:${eid}`,
  );
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, element } = useConfirm();
  const snack = useSnack();
  const now = useNow(10_000);
  const phone = usePhone();

  // A-06: 直近10分の発券数・失敗数。30秒ごとに取り直す。対応終了の件数も同じ間隔で数える（件数だけの集計で、読み取りは1000件に1回）
  useEffect(() => {
    let alive = true;
    const load = () => {
      session.api<DashboardResponse>({ op: 'dashboard', eid }).then(
        (d) => alive && setDash(d),
        (e) => alive && setError(errorMessage(e)),
      );
      getCountFromServer(query(collection(session.db, paths.tickets(eid)), where('state', '==', 'completed'))).then(
        (c) => alive && setDone(c.data().count),
        () => {},
      );
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [session, eid]);

  async function act(fn: () => Promise<unknown>, okText?: string) {
    setError(null);
    try {
      await fn();
      if (okText) snack(okText);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const b = board.status === 'ok' ? board.data : null;
  const qById = useMemo(() => new Map(queues.status === 'ok' ? queues.data.map((q) => [q.id, q]) : []), [queues]);
  const staffById = new Map(staff.status === 'ok' ? staff.data.map((s) => [s.id, s]) : []);
  const slotList = slots.status === 'ok' ? slots.data : [];
  const callNames = new Map((tickets.status === 'ok' ? tickets.data : []).map((t) => [t.id, t.callName]));
  const booths = useMemo(() => buildBooths(slotList, qById, event), [slots, qById, event.kind, event.consultMinutes]); // eslint-disable-line react-hooks/exhaustive-deps
  const students = booths.filter(isStudentView);
  const faculty = booths.filter((x) => x.kind === 'faculty');
  const totalWaiting = b ? Object.values(b.slots).reduce((n, s) => n + s.waitingNumbers.length, 0) : 0;
  const totalServing = b ? Object.values(b.slots).reduce((n, s) => n + s.servingNumbers.length, 0) : 0;
  const totalHeld = booths.filter((x) => x.kind === 'student').reduce((n, x) => n + x.held.length, 0) + (qById.get(FACULTY_SLOT_ID)?.skipped.length ?? 0);

  // ブース平均の待ち時間（待ちのある列だけの平均。職員相談は1列として数える）。来場者の画面の「いま並ぶと」と同じ計算
  const waitingCols = [...students, ...faculty.slice(0, 1)].filter((x) => x.waiting.length > 0);
  const avgWait = waitingCols.length ? Math.round(waitingCols.reduce((n, x) => n + (b?.slots[x.slotId] ? estimateWaitMinutes(b.slots[x.slotId]!, x.waiting.length) : 0), 0) / waitingCols.length) : 0;

  function staffLabel(uid: string): { text: string; stale: boolean; at?: string } {
    const s = staffById.get(uid);
    if (!s) return { text: '記録なし', stale: true };
    const ago = now - s.lastSeenAt.toMillis();
    return { text: `最終確認 ${formatClock(s.lastSeenAt.toMillis())}`, stale: ago > STALE_MS, at: formatClock(s.lastSeenAt.toMillis()) };
  }

  function forceRelease(slotId: string, staffUid: string, label: string) {
    confirm({
      title: `${label} の担当を外しますか`,
      body: '端末の故障や電池切れのときに使います。対応中の方は列に残り、次にこの列を担当したスタッフが引き継げます。外されたスタッフの端末では操作できなくなります。',
      confirmLabel: '担当を外す',
      danger: true,
      run: () => act(() => session.api({ op: 'forceRelease', eid, slotId, staffUid }), `${label} の担当を外しました`),
    });
  }

  // ---- 要対応（今の購読と dashboard の結果だけから作る） ----
  const live = event.state === 'scheduled' || event.state === 'open';
  const label = (x: BoothView) => (x.kind === 'student' ? `${x.no} ${x.name}` : x.reception ? '職員相談の受付' : `職員相談 ブース ${x.no}`);
  const unlogged = students.filter((x) => x.operator === 'none' && x.waiting.length > 0);
  const unloggedWaiting = unlogged.reduce((n, x) => n + x.waiting.length, 0);
  const attention: Attention[] = [];
  if (event.paused && live) {
    attention.push({
      key: 'global',
      urgent: false,
      title: '会場全体の受付を一時停止しています',
      detail: '新しい整理券は出ません。並んでいる方はそのまま呼べます。',
      ops: session.can('event.operate') ? (
        <button className="btn out" onClick={() => setGlobalPaused(false)}>
          再開する
        </button>
      ) : null,
    });
  }
  for (const w of dash?.warnings ?? []) {
    attention.push({
      key: `w-${w}`,
      urgent: true,
      title: WARNING_TITLE[w],
      detail: WARNING_TEXT[w],
      ops:
        w === 'issueSpike' && session.can('codes.manage') ? (
          <button className="btn out" onClick={() => onGo?.('prep', 'codes')}>
            コードを開く
          </button>
        ) : null,
    });
  }
  for (const [slotId, q] of qById) {
    for (const booth of q.booths) {
      const st = staffLabel(booth.staffUid);
      if (!st.stale) continue;
      const x = booths.find((v) => v.slotId === slotId && (v.kind === 'faculty' ? v.deviceUid === booth.staffUid : true));
      // 相談中は端末を触らず画面が消えていることがあるので、区切りを促す時間までは応答がなくても注意しない
      const talk = q.serving.find((e) => e.staffUid === booth.staffUid && e.state === 'in_progress');
      if (talk && now - talk.since.toMillis() < consultWarnMinutes(x?.consultMin ?? event.consultMinutes) * 60_000) continue;
      const name = x ? label(x) : slotId;
      attention.push({
        key: `stale-${slotId}-${booth.staffUid}`,
        urgent: true,
        time: st.at,
        title: `${name} の担当の端末から3分以上応答がありません`,
        detail: `${st.text}。端末が閉じている・電池が切れている可能性があります。`,
        ops: session.can('event.operate') ? (
          <button className="btn out" onClick={() => forceRelease(slotId, booth.staffUid, name)}>
            担当を外す
          </button>
        ) : null,
      });
    }
  }
  for (const s of slotList) {
    const bs = b?.slots[s.id];
    if (!bs || bs.status !== 'paused' || bs.pauseReason !== 'limit') continue;
    const name = s.kind === 'student' ? `${s.location ?? ''} ${s.profile.department} ${s.profile.nickname}`.trim() : '職員相談';
    const range = s.kind === 'faculty' ? DEFAULTS.facultyQueueLimit : DEFAULTS.studentQueueLimit;
    const waiting = bs.waitingNumbers.length;
    attention.push({
      key: `limit-${s.id}`,
      urgent: false,
      title: `${name} が上限に届き、受付が止まっています`,
      detail: '待ちが減ると自動で受付に戻ります。',
      ack: { text: `待ち ${waiting} / ${s.queueLimit}組`, ratio: s.queueLimit ? waiting / s.queueLimit : 1, label: `上限${s.queueLimit}組のうち${waiting}組が待っています` },
      ops:
        s.queueLimit + range.step <= range.max ? (
          <button className="btn out" onClick={() => act(() => session.api({ op: 'updateSlotSettings', eid, slotId: s.id, queueLimit: s.queueLimit + range.step }), `上限を ${s.queueLimit + range.step}組にしました`)}>
            上限を {s.queueLimit + range.step}組にする
          </button>
        ) : null,
    });
  }
  // 職員相談に担当がいない（学生ブースの未ログインは、上の赤い警告で扱う）
  if (event.state === 'open' && faculty.length === 1 && faculty[0]!.operator === 'none') {
    attention.push({
      key: 'faculty-nobody',
      urgent: false,
      title: '職員相談に担当がいません',
      detail: faculty[0]!.reception ? '受付の端末で「コード」の QR を読んでログインするか、「ブース」で本部の PC から受付を始めてください。' : '職員スタッフがコードでログインしてブース番号（S-1 など）を入れるか、「ブース」で職員ブースを本部の PC で運用すると受付が始まります。',
      ack: faculty[0]!.waiting.length > 0 ? { text: `待ち ${faculty[0]!.waiting.length}組` } : undefined,
    });
  }

  const count = attention.length + (unlogged.length > 0 ? 1 : 0);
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
      run: () => act(() => session.api({ op: 'setGlobalPaused', eid, paused }), paused ? '会場全体の受付を止めました' : '会場全体の受付を再開しました'),
    });
  }

  const venueControls = session.can('event.operate') && live;
  const devices = [...qById].flatMap(([slotId, q]) =>
    q.booths.map((booth) => {
      const x = booths.find((v) => v.slotId === slotId && (v.kind === 'faculty' ? v.deviceUid === booth.staffUid : true));
      return { slotId, uid: booth.staffUid, name: x ? label(x) : slotId, st: staffLabel(booth.staffUid) };
    }),
  );

  return (
    <>
      {element}
      {error && (
        <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}

      {unlogged.length > 0 && (
        <div className="alert" role="alert">
          <AIcon name="alert" />
          <span className="ll" style={{ flex: '1 1 240px' }}>
            担当者がログインしていないブースに {unloggedWaiting} 組が待っています（{unlogged.map((x) => `${x.no} ${x.name}`).join('、')}）
          </span>
          {session.can('event.toggle') && (
            <button className="btn" onClick={() => onGo?.('booths', unlogged[0]!.key)}>
              <AIcon name="pc" />
              PC で運用する
            </button>
          )}
        </div>
      )}
      {attention.map((a) => (
        <div key={a.key} className={`alert${a.urgent ? '' : ' warn'}`} role={a.urgent ? 'alert' : 'status'}>
          <AIcon name="alert" />
          <div className="msg">
            <span className="ll">{a.title}</span>
            <span className="bm">{a.detail}</span>
            {a.ack && (
              <>
                <span className="lm num">{a.ack.text}</span>
                {a.ack.ratio !== undefined && (
                  <div className="bar-ack" role="img" aria-label={a.ack.label}>
                    <span style={{ width: `${Math.min(100, Math.round(a.ack.ratio * 100))}%` }} />
                  </div>
                )}
              </>
            )}
          </div>
          {a.time && <span className="lm num">{a.time}</span>}
          {a.ops && <div className="acts">{a.ops}</div>}
        </div>
      ))}

      <section className="hero" aria-label="いまの待ち">
        <div>
          <div className="ll soft">いま会場で待っている人</div>
          <div className="figs">
            <div>
              <span className="dl num">{totalWaiting}</span> <span className="tl">組</span>
            </div>
            <div>
              <div className="ds num">{totalWaiting > 0 ? `約${avgWait}分` : '—'}</div>
              <div className="lm soft">ブース平均の待ち時間</div>
            </div>
          </div>
        </div>
        <button className="fab" onClick={() => onGo?.('booths')}>
          <AIcon name="grid" />
          ブースを操作する
        </button>
      </section>

      <div className="kpis">
        {(
          [
            ['clock', '待ち', totalWaiting, '組'],
            ['chat', '対応中', totalServing, '件'],
            ['pause', '保留中', totalHeld, '件'],
            ['check', '対応終了', done ?? '—', '件'],
          ] as const
        ).map(([icon, l, v, u]) => (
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

      <div className="cols">
        <div className="stack-w">
          <section className="mcard" aria-labelledby="board-h">
            <div className="mh" style={{ margin: 0 }}>
              <h2 className="tl" id="board-h">
                ブースの状態
              </h2>
              <span className="sp" />
              <span className="lm soft">{phone ? '押すと操作できます' : '人の印 1つ = 1組　点線 = 保留'}</span>
            </div>
            {students.length === 0 && faculty.length === 0 && <p className="bm soft">ブースがありません。「事前の準備」の「学生の枠」から登録してください。</p>}
            {students.length > 0 && (
              <div className={phone ? 'prows' : 'board'}>
                {students.map((x) =>
                  phone ? (
                    <BoothRow key={x.key} x={x} callName={x.serving ? callNames.get(x.serving.ticketId) : undefined} bsPaused={b?.slots[x.slotId]?.status === 'paused'} onOpen={() => onGo?.('booths', x.key)} />
                  ) : (
                    <BoothTile key={x.key} x={x} callName={x.serving ? callNames.get(x.serving.ticketId) : undefined} bsPaused={b?.slots[x.slotId]?.status === 'paused'} onOpen={() => onGo?.('booths', x.key)} />
                  ),
                )}
              </div>
            )}
            {faculty.length > 0 && (
              <>
                <h3 className="tm sec-h">職員相談（全学で1つの列）</h3>
                <div className="lm soft" style={{ marginBottom: 8 }}>
                  {faculty[0]!.reception
                    ? `受付の1台で操作します（職員 ${staffCountOf(event)}人）。呼んだ方が受付に来て「相談開始」を押すと、対応終了になります。`
                    : '各職員の端末か、本部の PC（「PC」の印のブース）で操作します。PC のブースは「ブース」から呼出〜終了まで操作できます。'}
                </div>
                <div className="ppl" aria-label={`職員相談の待ち ${faculty[0]!.waiting.length}組`}>
                  <Marks waiting={faculty[0]!.waiting.length} held={faculty[0]!.queue?.skipped.length ?? 0} />
                </div>
                <div className={phone ? 'prows' : 'board'}>
                  {faculty.map((x) =>
                    phone ? (
                      <BoothRow key={x.key} x={x} callName={x.serving ? callNames.get(x.serving.ticketId) : undefined} bsPaused={false} onOpen={() => onGo?.('booths', x.key)} />
                    ) : (
                      <BoothTile key={x.key} x={x} callName={x.serving ? callNames.get(x.serving.ticketId) : undefined} bsPaused={false} onOpen={() => onGo?.('booths', x.key)} />
                    ),
                  )}
                </div>
              </>
            )}
          </section>

          {devices.length > 0 && (
            <section className="mcard" aria-labelledby="dev-h">
              <h2 className="tl" id="dev-h" style={{ marginBottom: 4 }}>
                担当の端末
              </h2>
              {devices.map((d) => (
                <div key={`${d.slotId}-${d.uid}`} className="line">
                  <span style={{ display: 'grid', gap: 2 }}>
                    <span className="ll">{d.name}</span>
                    <span className={`lm${d.st.stale ? ' warn-text' : ' soft'}`}>
                      {d.st.stale && '応答なし · '}
                      {d.st.text}
                    </span>
                  </span>
                  {session.can('event.operate') && (
                    <button className="btn out" onClick={() => forceRelease(d.slotId, d.uid, d.name)}>
                      担当を外す（強制解除）
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>

        <div className="stack-y">
          <section className="mcard" aria-labelledby="venue-h">
            <h3 className="tm" id="venue-h">
              会場の受付
            </h3>
            <div className="line first">
              <span>発券</span>
              {event.paused ? <Pill kind="hold" icon="pause">一時停止中</Pill> : event.state === 'open' ? <Pill kind="ok" icon="check">受付中</Pill> : <Pill kind="idle" icon="clock">{EVENT_STATE_LABELS[event.state]}</Pill>}
            </div>
            <div className="line">
              <span>開場</span>
              <span className="num">{formatJst(event.opensAt.toMillis())}</span>
            </div>
            <div className="line">
              <span>閉場</span>
              <span className="num">{formatJst(event.closesAt.toMillis())}</span>
            </div>
            <div className="line">
              <span>直近10分の発券</span>
              <span className="tm num">{dash ? `${dash.issuedLast10m} 枚` : '—'}</span>
            </div>
            <div className="line">
              <span>入場コードの失敗（10分）</span>
              <span className="num">{dash ? `${dash.entryFailuresLast10m} 件` : '—'}</span>
            </div>
            <div className="line">
              <span>スタッフコードの失敗（10分）</span>
              <span className="num">{dash ? `${dash.staffFailuresLast10m} 件` : '—'}</span>
            </div>
            <div className="line">
              <span>保留の猶予</span>
              <span className="num">{event.skipReturnMinutes} 分</span>
            </div>
            {venueControls && (
              <>
                <div className="line">
                  <span style={{ display: 'grid', gap: 2 }}>
                    <span className="ll">会場全体の受付停止</span>
                    <span className="lm soft">並んでいる方はそのまま呼べます</span>
                  </span>
                  <Switch label="会場全体の受付を一時停止する" checked={event.paused} onChange={setGlobalPaused} />
                </div>
                <div className="acts" style={{ marginTop: 12 }}>
                  {event.state === 'scheduled' && (
                    <button
                      className="btn"
                      onClick={() =>
                        confirm({
                          title: '開場しますか',
                          body: '開場時刻を待たずに受付を始めます。来場者が一覧を見られるようになり、スタッフが呼び出せるようになります。',
                          confirmLabel: '開場する',
                          run: () => act(() => session.api({ op: 'openEvent', eid }), '開場しました'),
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
                        body: '待っている方の整理券をすべて無効にし（相談中の方は完了にします）、問診メモを消します。元に戻せません。閉場の1時間後に統計を残して削除します。',
                        confirmLabel: '閉場する',
                        danger: true,
                        run: () => act(() => session.api({ op: 'closeEvent', eid }), '閉場しました'),
                      })
                    }
                  >
                    いま閉場する
                  </button>
                </div>
              </>
            )}
            {session.can('event.manage') && (
              <div className="acts" style={{ marginTop: 12 }}>
                <button className="btn text" onClick={() => onGo?.('settings', 'event')}>
                  イベントの設定へ
                </button>
              </div>
            )}
          </section>

          {/* スマホではアカウントのシートに置く */}
          {!phone && <SystemStatusCard session={session} />}
        </div>
      </div>
    </>
  );
}

function Marks({ waiting, held }: { waiting: number; held: number }) {
  const shown = Math.min(waiting, MARKS_MAX);
  return (
    <>
      {Array.from({ length: shown }, (_, i) => (
        <span key={`w${i}`} className="pp" />
      ))}
      {waiting > shown && <span className="lm soft">+{waiting - shown}</span>}
      {Array.from({ length: Math.min(held, MARKS_MAX) }, (_, i) => (
        <span key={`h${i}`} className="pp h" />
      ))}
    </>
  );
}

/** いまの方。職員相談の受付は何組も続けて呼べるので、組数も出す */
function servingText(x: BoothView, callName: string | undefined): string {
  const n = x.reception ? (x.queue?.serving.length ?? 0) : 1;
  if (n > 1) return `呼出中 ${n}組`;
  return `${ticketNo(x.serving!.number)} ${callName ? `${callName}さん` : ''}`.trim();
}

/** ブース盤の1枚。番号・表示名・状態・人の印（待ち人数、保留は点線）。押すとブースの画面へ */
function BoothTile({ x, callName, bsPaused, onOpen }: { x: BoothView; callName: string | undefined; bsPaused: boolean; onOpen: () => void }) {
  const waiting = x.waiting.length;
  const who = x.serving ? servingText(x, callName) : x.operator === 'none' ? '—' : '待機中';
  return (
    <button className={`tile s-${x.state}`} onClick={onOpen} aria-label={`${x.no} ${x.name}、${operatorLabel(x)}、待ち${waiting}組`}>
      <div className="r">
        <span className="tm">{x.no}</span>
        <span className="bm">{x.name}</span>
        <span className="sp" />
        {x.operator === 'pc' && (
          <Pill kind="idle" icon="pc">
            PC
          </Pill>
        )}
      </div>
      <div className="r">
        <Badge kind={x.state} />
        {x.held.length > 0 && <Badge kind="hold" />}
        {bsPaused && <Pill kind="hold" icon="stop">受付停止</Pill>}
      </div>
      {x.kind === 'student' && (
        <div className="ppl">
          <Marks waiting={waiting} held={x.held.length} />
        </div>
      )}
      <div className="lm soft">{operatorLabel(x)}</div>
      <div className="r lm soft">
        <span>{x.kind === 'student' || x.reception || x.operator === 'pc' ? `待ち ${waiting}組` : '各職員の端末で操作'}</span>
        <span className="sp" />
        <span>{who}</span>
      </div>
    </button>
  );
}

/** スマホのブースの1行（番号・表示名・いまの方と待ち・状態）。色はタイルと同じ（呼出中＝黄、対応中＝墨） */
function BoothRow({ x, callName, bsPaused, onOpen }: { x: BoothView; callName: string | undefined; bsPaused: boolean; onOpen: () => void }) {
  const waiting = x.waiting.length;
  const who = x.serving ? servingText(x, callName) : null;
  const line = [who, x.kind === 'student' || x.reception || x.operator === 'pc' ? `待ち${waiting}組` : '各職員の端末で操作', x.held.length > 0 ? `保留${x.held.length}` : null, x.operator === 'pc' ? '本部PC' : null]
    .filter(Boolean)
    .join('・');
  return (
    <button className={`prow s-${x.state}`} onClick={onOpen} aria-label={`${x.no} ${x.name}、${operatorLabel(x)}、待ち${waiting}組`}>
      <span className="bid">{x.no}</span>
      <span className="col">
        <span className="ll nm">{x.name}</span>
        <span className="lm soft nm">{line}</span>
      </span>
      {bsPaused ? <Pill kind="hold" icon="stop">受付停止</Pill> : <Badge kind={x.state} />}
    </button>
  );
}

interface Attention {
  key: string;
  /** true なら赤い警告、false なら注意色 */
  urgent: boolean;
  title: string;
  detail: string;
  /** 時刻（右に出す） */
  time?: string;
  ack?: { text: string; ratio?: number; label?: string };
  ops?: ReactNode;
}
