// ブースの操作。左にブース一覧（絞り込みチップ付き）、右に選んだブースの詳細。
// 学生ブースは PC から呼出〜終了・保留・復帰まで操作できる。教員ブースは、各教員の端末で操作するブースは状態の表示だけ、
// 本部の PC で運用するブース（教員枠の adminBooths）は学生ブースと同じく呼出〜終了まで操作できる（1台の PC で複数の教員ブースをまとめて運用）。
// 読み取りは Today.tsx と同じ slots / queues / board の購読に、有効な整理券の1クエリを足すだけ（ブースごとには読まない）
import { useEffect, useMemo, useState } from 'react';
import { collection, orderBy, query, where } from 'firebase/firestore';
import { ACTIVE_TICKET_STATES, DEFAULTS, FACULTY_SLOT_ID, formatDuration, paths, type BoardDoc, type QueueAction, type QueueDoc, type SlotDoc, type TicketDoc } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useDoc, useNow, useQuery } from '../lib/hooks';
import { Loading, Notice, Switch } from '../ui';
import { AIcon, Badge, Pill } from './AIcon';
import { buildBooths, isStudentView, OPERATOR_LABELS, ticketNo, type BoothView, type Student, type Ticket } from './boothModel';
import { Chips } from './Chips';
import type { AdminEvent } from './Console';
import type { AdminSession } from './session';
import { useSnack } from './Snack';
import { usePhone } from './usePhone';

/** 呼出3分超で口頭呼出を促す、相談15分超で注意色（相談員の画面と同じ） */
const CALL_WARN_MS = 3 * 60_000;
const CONSULT_WARN_MS = 15 * 60_000;
/** 教員相談の待ちを何組まで並べるか（最大80組になるので、先頭だけ） */
const FACULTY_LIST_MAX = 10;

type BoothFilter = 'all' | 'call' | 'hold' | 'none' | 'pc';
const FILTERS: { id: BoothFilter; label: string; test: (b: BoothView) => boolean }[] = [
  { id: 'all', label: 'すべて', test: () => true },
  { id: 'call', label: '呼出中', test: (b) => b.state === 'calling' },
  { id: 'hold', label: '保留あり', test: (b) => b.held.length > 0 },
  { id: 'none', label: '未ログイン', test: (b) => b.operator === 'none' },
  { id: 'pc', label: 'PC で運用', test: (b) => b.operator === 'pc' },
];

export function Booths({ session, event, selected, onSelect }: { session: AdminSession; event: AdminEvent; selected: string | undefined; onSelect: (key: string) => void }) {
  const eid = event.id;
  const board = useDoc<BoardDoc>(session.db, paths.board(eid));
  const slots = useQuery<SlotDoc>(query(collection(session.db, paths.slots(eid)), orderBy('order')), `a-slots:${eid}`);
  const queues = useQuery<QueueDoc>(collection(session.db, `events/${eid}/queues`), `a-queues:${eid}`);
  // 有効な整理券（待ち・呼出中・相談中・保留中）を1クエリで取り、ブースごとに振り分ける。管理者は全件読める
  const tickets = useQuery<TicketDoc>(
    query(collection(session.db, paths.tickets(eid)), where('state', 'in', [...ACTIVE_TICKET_STATES])),
    `a-tickets-active:${eid}`,
  );
  const now = useNow(1000);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BoothFilter>('all');
  const canOperate = session.can('queue.operate');
  const canToggle = session.can('event.toggle');
  const phone = usePhone();

  const qById = useMemo(() => new Map(queues.status === 'ok' ? queues.data.map((q) => [q.id, q]) : []), [queues]);
  const views = useMemo(() => (slots.status === 'ok' ? buildBooths(slots.data, qById, event.consultMinutes) : []), [slots, qById, event.consultMinutes]);

  if (slots.status === 'loading' || queues.status === 'loading' || board.status === 'loading') return <Loading />;
  if (slots.status === 'error' || queues.status === 'error' || board.status === 'error') {
    return (
      <Notice kind="danger" icon="alert">
        ブースの状態を読み込めませんでした。ページを再読み込みしてください。
      </Notice>
    );
  }

  const byId = new Map<string, Ticket>(tickets.status === 'ok' ? tickets.data.map((t) => [t.id, t]) : []);
  const open = event.state === 'open';
  const test = FILTERS.find((f) => f.id === filter)!.test;
  const shown = views.filter(test);
  const current = views.find((v) => v.key === selected) ?? shown[0] ?? views[0];
  // スマホは一覧と詳細を別の画面にする（#booths は一覧、#booths/<ID> は詳細。上のバーの「戻る」で一覧へ）
  const showList = !phone || !selected;
  const showDetail = !phone || !!selected;

  return (
    <>
      {error && (
        <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}
      {!open && (
        <Notice kind="info" icon="clock">
          {event.state === 'scheduled' ? '開場前です。開場すると呼出などの操作ができます。' : '閉場しているため、操作できません。'}
        </Notice>
      )}
      {!canOperate && (
        <Notice kind="info" icon="alert">
          この権限では閲覧のみです（列の操作は担当者以上ができます）。
        </Notice>
      )}
      {tickets.status === 'error' && (
        <Notice kind="warn" icon="alert">
          整理券の情報を読み込めませんでした。番号と呼び名が表示されないことがあります。
        </Notice>
      )}
      {views.length === 0 || !current ? (
        <p className="bm soft">ブースがありません。「イベント設定」の「学生の枠」から登録してください。</p>
      ) : (
        <>
          {showList && (
            <>
              <div style={{ marginTop: phone ? 0 : 16 }} />
              <Chips label="ブースの絞り込み" items={FILTERS.map((f) => ({ id: f.id, label: f.label, count: views.filter(f.test).length }))} value={filter} onChange={setFilter} />
            </>
          )}
          <div className="split">
            {showList && (
            <div className="blist">
              {shown.map((x) => (
                <button key={x.key} className={`bi s-${x.state}`} aria-current={!phone && x.key === current.key} onClick={() => onSelect(x.key)}>
                  <span className="bid">{x.no}</span>
                  <span>
                    <span className="tm nm">{x.name}</span>
                    <span className="lm soft nm">
                      {OPERATOR_LABELS[x.operator]}・待ち {x.waiting.length}組
                    </span>
                  </span>
                  <span className="stk">
                    <Badge kind={x.state} />
                    {x.held.length > 0 && <Badge kind="hold" />}
                  </span>
                  {phone && <AIcon name="chev" />}
                </button>
              ))}
              {shown.length === 0 && <p className="bm soft">当てはまるブースはありません</p>}
            </div>
            )}
            {!showDetail ? null : isStudentView(current) ? (
              <StudentDetail
                key={current.key}
                session={session}
                eid={eid}
                event={event}
                x={current}
                byId={byId}
                now={now}
                ctrl={canOperate && open}
                canOperate={canOperate}
                canToggle={canToggle}
                onError={setError}
              />
            ) : (
              <FacultyDetail
                key={current.key}
                session={session}
                eid={eid}
                event={event}
                x={current}
                byId={byId}
                now={now}
                ctrl={canOperate && open}
                canOperate={canOperate}
                canToggle={canToggle}
                onError={setError}
                onSelect={onSelect}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}

/** 対応を終えたときだけ出す、小さなお祝い */
function Cele() {
  return (
    <div className="cele" aria-hidden="true">
      <div className="ck">
        <AIcon name="check" />
      </div>
      {Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2;
        return <i key={i} style={{ ['--x' as string]: `${Math.round(Math.cos(a) * 88)}px`, ['--y' as string]: `${Math.round(Math.sin(a) * 56)}px` }} />;
      })}
    </div>
  );
}

const callNameOf = (t: Ticket | undefined) => (t?.callName ? `${t.callName}さん` : '');
/** 「No.012 みさきさん」 */
const personOf = (n: number, t: Ticket | undefined) => [ticketNo(n), callNameOf(t)].filter(Boolean).join(' ');

function StudentDetail({
  session,
  eid,
  event,
  x,
  byId,
  now,
  ctrl,
  canOperate,
  canToggle,
  onError,
}: {
  session: AdminSession;
  eid: string;
  event: AdminEvent;
  x: BoothView & { slot: Student };
  byId: Map<string, Ticket>;
  now: number;
  ctrl: boolean;
  canOperate: boolean;
  canToggle: boolean;
  onError: (msg: string | null) => void;
}) {
  const slot = x.slot;
  const slotId = slot.id;
  const snack = useSnack();
  const [busy, setBusy] = useState(false);
  const [cele, setCele] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);

  useEffect(() => {
    if (!cele) return;
    const id = setTimeout(() => setCele(false), 1700);
    return () => clearTimeout(id);
  }, [cele]);

  async function run(fn: () => Promise<unknown>, okText: string, celebrate = false) {
    setBusy(true);
    onError(null);
    try {
      await fn();
      snack(okText);
      if (celebrate) setCele(true);
    } catch (e) {
      onError(`${x.no} ${x.name}: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }
  const action = (a: QueueAction, okText: string, ticketId?: string, celebrate = false) =>
    run(() => session.api({ op: 'queueAction', eid, slotId, action: a, ...(ticketId ? { ticketId } : {}) }), okText, celebrate);
  const settings = (patch: { paused?: boolean; queueLimit?: number; consultMinutes?: number | null; adminManaged?: boolean }, okText: string) =>
    run(() => session.api({ op: 'updateSlotSettings', eid, slotId, ...patch }), okText);

  const cur = x.serving;
  const range = DEFAULTS.studentQueueLimit;
  const consultRange = DEFAULTS.slotConsultMinutes;
  const paused = slot.paused;

  return (
    <section className="mcard detail" aria-label={`${x.no} ${x.name}`} aria-live="polite">
      <div className="top" style={{ margin: 0, alignItems: 'flex-start' }}>
        <div>
          <div className="lm soft">学生ブース</div>
          <h2 className="hs">
            {x.no} {x.name}
          </h2>
          <div className="lm soft">{OPERATOR_LABELS[x.operator]}</div>
        </div>
        <span className="sp" />
        {canToggle && (
          <div className="mseg" role="group" aria-label="操作する人">
            <button disabled={busy} aria-pressed={x.operator !== 'pc'} onClick={() => x.operator === 'pc' && void settings({ adminManaged: false }, `${x.no} をスタッフの操作に戻しました`)}>
              スタッフ
            </button>
            <button disabled={busy} aria-pressed={x.operator === 'pc'} onClick={() => x.operator !== 'pc' && void settings({ adminManaged: true }, `${x.no} を本部の PC で運用します`)}>
              <AIcon name="pc" />
              PC で運用
            </button>
          </div>
        )}
      </div>

      {x.operator === 'none' ? (
        <div className="cur">
          <Badge kind="none" />
          <p className="bl" style={{ margin: 0 }}>
            ブースの担当者がログインしていません。PC で運用に切り替えると、本部から呼出から終了まで操作できます。
          </p>
          {canToggle && (
            <div className="acts">
              <button className="fab md" disabled={busy} onClick={() => void settings({ adminManaged: true }, `${x.no} を本部の PC で運用します`)}>
                <AIcon name="pc" />
                PC で運用する
              </button>
            </div>
          )}
          {cele && <Cele />}
        </div>
      ) : (
        <CurrentPanel x={x} byId={byId} now={now} busy={busy} ctrl={ctrl} canOperate={canOperate} cele={cele} holdMinutes={event.skipReturnMinutes} action={action} />
      )}

      <h3 className="tm sec-h">
        保留中 <span className="soft num">{x.held.length}</span>
      </h3>
      {x.held.length > 0 ? (
        <ul className="q">
          {x.held.map((h) => {
            const left = h.returnDeadline.toMillis() - now;
            const t = byId.get(h.ticketId);
            return (
              <li key={h.ticketId}>
                <span className="qn num">{String(h.number).padStart(3, '0')}</span>
                <span className="bl">{callNameOf(t)}</span>
                <span className="sp" />
                <span className="lm num" style={left < 180_000 ? { color: 'var(--bad)' } : undefined}>
                  あと {formatDuration(left)}
                </span>
                {canOperate && (
                  <button className="btn tonal" disabled={busy || !ctrl || left <= 0} onClick={() => void action('return', `${personOf(h.number, t)}を列に戻しました（番号順）`, h.ticketId)}>
                    <AIcon name="back" />
                    復帰
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="bm soft" style={{ margin: 0 }}>
          ありません。来なかった人を保留にすると、{event.skipReturnMinutes}分以内なら復帰できます。
        </p>
      )}

      <h3 className="tm sec-h">
        待っている人 <span className="soft num">{x.waiting.length}</span>
        <span className="lm soft num"> / 上限 {slot.queueLimit}組</span>
      </h3>
      {x.waiting.length > 0 ? (
        <ul className="q">
          {x.waiting.map((e, i) => {
            const t = byId.get(e.ticketId);
            const mins = (i + (cur ? 1 : 0)) * x.consultMin;
            const expanded = openRow === e.ticketId;
            return (
              <li key={e.ticketId}>
                <button className="qb" aria-expanded={expanded} onClick={() => setOpenRow(expanded ? null : e.ticketId)}>
                  <span className="qn num">{String(e.number).padStart(3, '0')}</span>
                  <span style={{ display: 'grid', flex: 1 }}>
                    <span className="bl">{callNameOf(t)}</span>
                    {t && (
                      <span className="lm soft">
                        {t.grade ?? '学年の回答なし'}
                        {t.themes.length > 0 && ` · ${t.themes.map((th) => `#${th}`).join(' ')}`}
                        {t.memo && !expanded ? ' · メモあり' : ''}
                      </span>
                    )}
                  </span>
                  <span className="lm soft num">{mins === 0 ? 'まもなく' : `目安 約${mins}分`}</span>
                </button>
                {expanded && <div className="memo">{t?.memo ?? 'メモはありません。'}</div>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="bm soft" style={{ margin: 0 }}>
          いません。
        </p>
      )}

      <div className="line" style={{ marginTop: 16 }}>
        <div>
          <div className="ll">1人あたりの相談時間</div>
          <div className="lm soft">待ち時間の目安に使います{slot.consultMinutes == null ? `（イベントの値 ${event.consultMinutes}分）` : ''}</div>
        </div>
        <div className="step">
          <button aria-label="1分減らす" disabled={busy || !canToggle || x.consultMin <= consultRange.min} onClick={() => void settings({ consultMinutes: x.consultMin - 1 }, `${x.no} の相談時間を ${x.consultMin - 1}分にしました`)}>
            −
          </button>
          <output className="num">{x.consultMin} 分</output>
          <button aria-label="1分増やす" disabled={busy || !canToggle || x.consultMin >= consultRange.max} onClick={() => void settings({ consultMinutes: x.consultMin + 1 }, `${x.no} の相談時間を ${x.consultMin + 1}分にしました`)}>
            ＋
          </button>
        </div>
      </div>
      {canToggle && slot.consultMinutes != null && (
        <div className="acts">
          <button className="btn text" disabled={busy} onClick={() => void settings({ consultMinutes: null }, `${x.no} の相談時間をイベントの値（${event.consultMinutes}分）に戻しました`)}>
            イベントの値（{event.consultMinutes}分）に戻す
          </button>
        </div>
      )}
      <div className="line">
        <div>
          <div className="ll">受付の一時停止</div>
          <div className="lm soft">並んでいる方は呼べます。新しい整理券だけ止まります</div>
        </div>
        <Switch label={`${x.no} の受付を一時停止する`} checked={paused} disabled={busy || !canToggle} onChange={(v) => void settings({ paused: v }, v ? `${x.no} の受付を止めました` : `${x.no} の受付を再開しました`)} />
      </div>
      <div className="line">
        <div>
          <div className="ll">待ちの上限</div>
          <div className="lm soft">{range.min}〜{range.max}組</div>
        </div>
        <div className="step">
          <button aria-label="上限を減らす" disabled={busy || !canToggle || slot.queueLimit <= range.min} onClick={() => void settings({ queueLimit: slot.queueLimit - range.step }, `${x.no} の上限を ${slot.queueLimit - range.step}組にしました`)}>
            −
          </button>
          <output className="num">{slot.queueLimit} 組</output>
          <button aria-label="上限を増やす" disabled={busy || !canToggle || slot.queueLimit >= range.max} onClick={() => void settings({ queueLimit: slot.queueLimit + range.step }, `${x.no} の上限を ${slot.queueLimit + range.step}組にしました`)}>
            ＋
          </button>
        </div>
      </div>
    </section>
  );
}

type ActionFn = (a: QueueAction, okText: string, ticketId?: string, celebrate?: boolean) => Promise<void>;

/** 対応中の表示と、呼出〜終了の操作（PC で運用するブース。学生・教員で共通） */
function CurrentPanel({
  x,
  byId,
  now,
  busy,
  ctrl,
  canOperate,
  cele,
  holdMinutes,
  action,
}: {
  x: BoothView;
  byId: Map<string, Ticket>;
  now: number;
  busy: boolean;
  ctrl: boolean;
  canOperate: boolean;
  cele: boolean;
  holdMinutes: number;
  action: ActionFn;
}) {
  const cur = x.serving;
  const next = x.waiting[0];
  const nextTicket = next ? byId.get(next.ticketId) : undefined;
  if (!cur) {
    return (
      <div className="cur">
        <Badge kind="idle" />
        <div className="tl">{x.waiting.length ? '次の方を呼べます' : '待っている人はいません'}</div>
        {canOperate && (
          <div className="acts">
            <button className="fab md" disabled={busy || !ctrl || x.waiting.length === 0} onClick={() => void action('call', `${x.kind === 'faculty' ? `${x.no} に` : ''}${personOf(next!.number, nextTicket)}を呼び出しました`)}>
              <AIcon name="bell" />
              次の方を呼ぶ{next ? `（${personOf(next.number, nextTicket)}）` : ''}
            </button>
          </div>
        )}
        {cele && <Cele />}
      </div>
    );
  }
  const curTicket = byId.get(cur.ticketId);
  const who = personOf(cur.number, curTicket);
  const elapsed = now - cur.since.toMillis();
  const warn = elapsed > (cur.state === 'calling' ? CALL_WARN_MS : CONSULT_WARN_MS);
  return (
    <div className={`cur${cur.state === 'calling' ? ' calling' : ' talk'}`}>
      <Badge kind={cur.state === 'calling' ? 'calling' : 'talk'} />
      <div className="hm">{who}</div>
      <div className="bm soft">
        {cur.state === 'calling' ? '呼び出してから' : '対応を始めてから'} <span className={`num${warn ? ' warn-text' : ''}`}>{formatDuration(elapsed)}</span>
      </div>
      {warn && <div className="bm warn-text">{cur.state === 'calling' ? '3分を過ぎました。口頭でもお呼びください。' : '15分を過ぎました。'}</div>}
      {cur.state === 'calling' && curTicket?.arrivingAt && <div className="bm soft">向かっています</div>}
      {curTicket && (
        <div className="bm soft">
          {curTicket.grade ?? '学年の回答なし'}
          {curTicket.themes.length > 0 && ` · ${curTicket.themes.map((t) => `#${t}`).join(' ')}`}
        </div>
      )}
      {curTicket?.memo && <div className="memo">{curTicket.memo}</div>}
      {canOperate && (
        <div className="acts">
          {cur.state === 'calling' ? (
            <>
              <button className="fab md" disabled={busy || !ctrl} onClick={() => void action('start', '対応を始めました', cur.ticketId)}>
                <AIcon name="chat" />
                対応を始める
              </button>
              <button className="btn warn" disabled={busy || !ctrl} onClick={() => void action('hold', `${who}を保留にしました（${holdMinutes}分）`, cur.ticketId)}>
                <AIcon name="pause" />
                来ないので保留
              </button>
            </>
          ) : (
            <button className="fab md" disabled={busy || !ctrl} onClick={() => void action('complete', `${who}の対応を終えました`, cur.ticketId, true)}>
              <AIcon name="check" />
              対応を終える
            </button>
          )}
        </div>
      )}
      {cele && <Cele />}
    </div>
  );
}

/** ブース番号の形（関数側と同じ: 英数字とハイフン、16字まで） */
const BOOTH_RE = /^[0-9A-Za-z-]{1,16}$/;

/**
 * 教員ブース。各教員の端末で操作するブースは状態の表示だけ。
 * 本部の PC で運用するブース（adminBooths）は、呼出〜終了・保留・復帰まで操作できる。
 * どの教員ブースからでも、PC で運用するブースの追加・取りやめができる
 */
function FacultyDetail({
  session,
  eid,
  event,
  x,
  byId,
  now,
  ctrl,
  canOperate,
  canToggle,
  onError,
  onSelect,
}: {
  session: AdminSession;
  eid: string;
  event: AdminEvent;
  x: BoothView;
  byId: Map<string, Ticket>;
  now: number;
  ctrl: boolean;
  canOperate: boolean;
  canToggle: boolean;
  onError: (msg: string | null) => void;
  onSelect: (key: string) => void;
}) {
  const snack = useSnack();
  const [busy, setBusy] = useState(false);
  const [cele, setCele] = useState(false);
  const [newBooth, setNewBooth] = useState('');
  const pc = x.operator === 'pc';
  const adminBooths = x.slot.kind === 'faculty' ? (x.slot.adminBooths ?? []) : [];
  const staffBooths = (x.queue?.booths ?? []).map((b) => b.booth);
  const cur = x.serving;
  const curTicket = cur ? byId.get(cur.ticketId) : undefined;
  const elapsed = cur ? now - cur.since.toMillis() : 0;
  const waiting = x.waiting;
  const skipped = x.queue?.skipped ?? [];

  useEffect(() => {
    if (!cele) return;
    const id = setTimeout(() => setCele(false), 1700);
    return () => clearTimeout(id);
  }, [cele]);

  async function run(fn: () => Promise<unknown>, okText: string, celebrate = false): Promise<boolean> {
    setBusy(true);
    onError(null);
    try {
      await fn();
      snack(okText);
      if (celebrate) setCele(true);
      return true;
    } catch (e) {
      onError(`教員相談 ${x.no}: ${errorMessage(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const action: ActionFn = async (a, okText, ticketId, celebrate = false) => {
    await run(() => session.api({ op: 'queueAction', eid, slotId: x.slotId, action: a, ...(ticketId ? { ticketId } : {}), ...(a !== 'return' && x.booth ? { booth: x.booth } : {}) }), okText, celebrate);
  };
  const saveBooths = (next: string[], okText: string) => run(() => session.api({ op: 'updateSlotSettings', eid, slotId: x.slotId, adminBooths: next }), okText);

  const candidate = newBooth.trim();
  const candidateError =
    candidate === ''
      ? null
      : !BOOTH_RE.test(candidate)
        ? '英数字とハイフンで16字までにしてください（例: S-1）'
        : adminBooths.includes(candidate)
          ? 'すでに PC で運用しています'
          : staffBooths.includes(candidate)
            ? '教員の端末が使っているブース番号です'
            : null;
  async function addBooth() {
    if (!candidate || candidateError) return;
    if (await saveBooths([...adminBooths, candidate], `教員相談 ${candidate} を本部の PC で運用します`)) {
      setNewBooth('');
      onSelect(`${FACULTY_SLOT_ID}:${candidate}`);
    }
  }
  const removeBooth = (b: string) => void saveBooths(adminBooths.filter((v) => v !== b), `教員相談 ${b} の PC での運用をやめました`);

  return (
    <section className="mcard detail" aria-label={`教員ブース ${x.no}`} aria-live="polite">
      <div className="top" style={{ margin: 0, alignItems: 'flex-start' }}>
        <div>
          <div className="lm soft">教員ブース</div>
          <h2 className="hs">
            {x.no} {x.name}
          </h2>
          <div className="lm soft">{OPERATOR_LABELS[x.operator]}</div>
        </div>
        <span className="sp" />
        {pc && canToggle && (
          <button className="btn text" disabled={busy || cur !== null} title={cur ? '対応中の方を終えるか保留にしてから' : undefined} onClick={() => removeBooth(x.no)}>
            PC での運用をやめる
          </button>
        )}
      </div>

      {pc ? (
        <CurrentPanel x={x} byId={byId} now={now} busy={busy} ctrl={ctrl} canOperate={canOperate} cele={cele} holdMinutes={event.skipReturnMinutes} action={action} />
      ) : (
        <>
          <div className="alert warn" style={{ marginTop: 16, marginBottom: 0 }}>
            <AIcon name="pc" />
            <span className="msg ll">
              {x.operator === 'none' ? '教員スタッフがログインしていません。下の「PC で運用する教員ブース」にブース番号を足すと、この PC から呼出〜終了まで操作できます。' : 'この教員の端末で操作します（管理画面からは呼出・終了ができません）。'}
            </span>
          </div>
          <div className="cur">
            <Badge kind={x.state} />
            {cur ? (
              <>
                <div className="hm">{personOf(cur.number, curTicket)}</div>
                <div className="bm soft">
                  {cur.state === 'calling' ? '呼び出してから' : '対応を始めてから'} <span className="num">{formatDuration(elapsed)}</span>
                </div>
              </>
            ) : (
              <div className="tl">{x.operator === 'none' ? '担当のブースがありません' : '対応中の方はいません'}</div>
            )}
          </div>
        </>
      )}

      {(pc || skipped.length > 0) && (
        <>
          <h3 className="tm sec-h">
            保留中（全学で1つの列） <span className="soft num">{skipped.length}</span>
          </h3>
          {skipped.length > 0 ? (
            <ul className="q">
              {skipped.map((h) => {
                const left = h.returnDeadline.toMillis() - now;
                const t = byId.get(h.ticketId);
                return (
                  <li key={h.ticketId}>
                    <span className="qn num">{String(h.number).padStart(3, '0')}</span>
                    <span className="bl">{callNameOf(t)}</span>
                    <span className="sp" />
                    <span className="lm num" style={left < 180_000 ? { color: 'var(--bad)' } : undefined}>
                      あと {formatDuration(left)}
                    </span>
                    {pc && canOperate && (
                      <button className="btn tonal" disabled={busy || !ctrl || left <= 0} onClick={() => void action('return', `${personOf(h.number, t)}を列に戻しました（番号順）`, h.ticketId)}>
                        <AIcon name="back" />
                        復帰
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="bm soft" style={{ margin: 0 }}>
              ありません。来なかった人を保留にすると、{event.skipReturnMinutes}分以内なら復帰できます。
            </p>
          )}
        </>
      )}

      <h3 className="tm sec-h">
        待っている人（全学で1つの列） <span className="soft num">{waiting.length}</span>
      </h3>
      {waiting.length > 0 ? (
        <ul className="q">
          {waiting.slice(0, FACULTY_LIST_MAX).map((e) => {
            const t = byId.get(e.ticketId);
            return (
              <li key={e.ticketId}>
                <span className="qn num">{String(e.number).padStart(3, '0')}</span>
                <span className="bl">{callNameOf(t)}</span>
                <span className="sp" />
                {t && <span className="lm soft">{t.grade ?? '学年の回答なし'}</span>}
              </li>
            );
          })}
          {waiting.length > FACULTY_LIST_MAX && (
            <li>
              <span className="lm soft">ほか {waiting.length - FACULTY_LIST_MAX}組</span>
            </li>
          )}
        </ul>
      ) : (
        <p className="bm soft" style={{ margin: 0 }}>
          いません。
        </p>
      )}

      <h3 className="tm sec-h">
        PC で運用する教員ブース <span className="soft num">{adminBooths.length}</span>
      </h3>
      <p className="lm soft" style={{ marginTop: 0 }}>
        教員の端末を使わずに、この PC 1台で複数の教員ブースをまとめて操作します。ブースごとに1組ずつ呼べます。
      </p>
      {adminBooths.length > 0 && (
        <div className="acts" style={{ marginTop: 0 }}>
          {adminBooths.map((b) => (
            <button key={b} className="btn out" aria-current={b === x.booth} onClick={() => onSelect(`${FACULTY_SLOT_ID}:${b}`)}>
              <AIcon name="pc" />
              {b}
            </button>
          ))}
        </div>
      )}
      {canToggle ? (
        <form
          className="line"
          onSubmit={(e) => {
            e.preventDefault();
            void addBooth();
          }}
        >
          <div className="field" style={{ flex: 1, margin: 0 }}>
            <label className="ll" htmlFor="fac-new-booth">
              ブース番号を足す
            </label>
            <input
              id="fac-new-booth"
              className="in"
              placeholder="例: S-1"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={16}
              value={newBooth}
              aria-invalid={candidateError !== null}
              aria-describedby={candidateError ? 'fac-new-booth-err' : undefined}
              onChange={(e) => setNewBooth(e.target.value)}
              disabled={busy}
            />
            {candidateError && (
              <div id="fac-new-booth-err" className="lm warn-text">
                {candidateError}
              </div>
            )}
          </div>
          <button type="submit" className="btn tonal" disabled={busy || !candidate || candidateError !== null}>
            <AIcon name="pc" />
            PC で運用する
          </button>
        </form>
      ) : (
        <p className="lm soft">この権限ではブースの追加・取りやめはできません。</p>
      )}

      <div className="acts" style={{ marginTop: 16 }}>
        <Pill kind="idle" icon="clock">
          1組の目安 {x.consultMin}分
        </Pill>
      </div>
    </section>
  );
}
