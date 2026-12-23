// 職員個別相談の受付（単一型）。職員は端末を持たず、受付の1台で1つの列を操作する。
// 「次の方を呼ぶ」→ 受付に来たら「相談開始」→ その時点で対応終了（ブース分けも、相談の終わりの操作もない）。
// 続けて呼べるのは職員の人数まで。相談開始と保留は5秒待ってから送り、そのあいだは取り消せる
import { useEffect, useRef, useState } from 'react';
import { collection, query, where } from 'firebase/firestore';
import {
  ACTIVE_TICKET_STATES,
  DEFAULTS,
  FACULTY_SLOT_ID,
  FUNCTION_NAMES,
  formatDuration,
  isPastLastCall,
  paths,
  staffCountOf,
  type BoardDoc,
  type CallNextResponse,
  type QueueDoc,
  type ReturnTicketRequest,
  type SetQueueLimitRequest,
  type SetSlotPausedRequest,
  type SetStaffCountRequest,
  type SlotDoc,
  type TicketDoc,
  type TicketRequest,
} from '@nt/shared';
import { call, errorMessage } from '../lib/api';
import { useDoc, useKeepAwake, useNow, useQuery } from '../lib/hooks';
import { Header, Icon, Loading, Notice, Switch } from '../ui';
import type { StaffContext } from './StaffApp';
import './staff.css';
import './reception.css';

const UNDO_MS = 5000;
/** 呼出3分超で口頭呼出を促す（学生スタッフの画面と同じ） */
const CALL_WARN_MS = 3 * 60_000;
const DONE_ROWS = 3;

type Ticket = TicketDoc & { id: string };
type Pending = { ticketId: string; number: number; kind: 'start' | 'skip'; until: number };

const no = (n: number) => `No.${String(n).padStart(3, '0')}`;

export function Reception({ ctx }: { ctx: StaffContext }) {
  const { c, eid, event } = ctx;
  const slot = useDoc<SlotDoc>(c.db, paths.slot(eid, FACULTY_SLOT_ID));
  const queue = useDoc<QueueDoc>(c.db, paths.queue(eid, FACULTY_SLOT_ID));
  const board = useDoc<BoardDoc>(c.db, paths.board(eid));
  const tickets = useQuery<TicketDoc>(
    query(collection(c.db, paths.tickets(eid)), where('slotId', '==', FACULTY_SLOT_ID), where('state', 'in', [...ACTIVE_TICKET_STATES])),
    `rc-active:${eid}`,
  );
  const completed = useQuery<TicketDoc>(
    query(collection(c.db, paths.tickets(eid)), where('slotId', '==', FACULTY_SLOT_ID), where('state', '==', 'completed')),
    `rc-done:${eid}`,
  );
  const now = useNow(500);
  useKeepAwake();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** まだ送っていない相談開始・保留（取り消せる） */
  const [pending, setPendingState] = useState<Pending[]>([]);
  /** 送ったあと、画面の列に反映されるまでの整理券 */
  const [sent, setSent] = useState<Record<string, Pending['kind']>>({});
  const pendingRef = useRef<Pending[]>([]);
  const setPending = (next: Pending[]) => {
    pendingRef.current = next;
    setPendingState(next);
  };

  async function run(fn: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function send(p: Pending): Promise<void> {
    setSent((s) => ({ ...s, [p.ticketId]: p.kind }));
    try {
      await call<TicketRequest>(c.functions, p.kind === 'start' ? FUNCTION_NAMES.startConsult : FUNCTION_NAMES.skipTicket, { ticketId: p.ticketId });
    } catch (e) {
      setError(`${no(p.number)}: ${errorMessage(e)}`);
      // 失敗したら呼出中に戻す
      setSent(({ [p.ticketId]: _, ...rest }) => rest);
    }
  }
  /** 取り消しを待っている操作をすべて送る（次の方を呼ぶ前・画面を離れるとき） */
  const flush = () => {
    const list = pendingRef.current;
    if (list.length === 0) return Promise.resolve();
    setPending([]);
    return Promise.all(list.map(send));
  };

  // 5秒たったものから送る
  useEffect(() => {
    if (pending.length === 0) return;
    const id = setTimeout(
      () => {
        const t = Date.now();
        const due = pendingRef.current.filter((p) => p.until <= t);
        setPending(pendingRef.current.filter((p) => p.until > t));
        due.forEach((p) => void send(p));
      },
      Math.max(0, Math.min(...pending.map((p) => p.until)) - Date.now()),
    );
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);
  // 画面を離れる・閉じるときは待たずに送る
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const onHide = () => void flushRef.current();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
    };
  }, []);

  // 列に反映されたら「送ったあと」の印を消す（保留から戻って呼び直した方を隠さないため）
  const serving = queue.status === 'ok' ? queue.data?.serving : undefined;
  useEffect(() => {
    if (!serving) return;
    setSent((s) => {
      const rest = Object.fromEntries(Object.entries(s).filter(([id]) => serving.some((e) => e.ticketId === id)));
      return Object.keys(rest).length === Object.keys(s).length ? s : rest;
    });
  }, [serving]);

  if (slot.status === 'loading' || queue.status === 'loading') return <Loading />;
  const s = slot.status === 'ok' ? slot.data : null;
  const q = queue.status === 'ok' ? queue.data : null;
  if (!s || !q) {
    return (
      <main className="page">
        <Header eyebrow="受付 · RECEPTION" />
        <Notice kind="danger" icon="alert">
          列の情報を読み込めませんでした。ページを再読み込みしてください。
        </Notice>
      </main>
    );
  }

  const byId = new Map<string, Ticket>(tickets.status === 'ok' ? tickets.data.map((t) => [t.id, t]) : []);
  const nameOf = (id: string) => {
    const t = byId.get(id);
    return t ? `${t.callName}さん` : '';
  };
  const detailOf = (id: string) => {
    const t = byId.get(id);
    return t ? [t.grade ?? '学年の回答なし', ...t.themes].join(' · ') : '';
  };
  const open = event.state === 'open';
  const count = staffCountOf(event);
  const countRange = DEFAULTS.staffCount;
  const limitRange = DEFAULTS.facultyQueueLimit;
  const hidden = (id: string) => pending.some((p) => p.ticketId === id) || id in sent;
  const calling = q.serving.filter((e) => !hidden(e.ticketId)).sort((a, b) => a.number - b.number);
  const next = q.waiting[0];
  const full = calling.length >= count;
  const done = completed.status === 'ok' ? [...completed.data].sort((a, b) => (b.completedAt?.toMillis() ?? 0) - (a.completedAt?.toMillis() ?? 0)) : [];
  const holds = [...q.skipped].sort((a, b) => a.number - b.number);

  const bs = board.status === 'ok' ? board.data?.slots[FACULTY_SLOT_ID] : undefined;
  const [stateText, stateOk] = !open
    ? ['開場前', false]
    : bs?.status === 'paused'
      ? [bs.pauseReason === 'global' ? '会場全体の受付を停止中' : bs.pauseReason === 'limit' ? '上限に達したため停止中' : '新しい受付を停止中', false]
      : bs && isPastLastCall(bs, event.closesAt.toMillis(), now)
        ? ['最終受付を過ぎたため受付終了', false]
        : ['受付中', true];

  const callNext = () =>
    void run(async () => {
      // 取り消しを待っている分を先に送らないと、サーバーではまだ呼出中に数えられる
      await flush();
      await call<undefined, CallNextResponse>(c.functions, FUNCTION_NAMES.callNext);
    });
  const later = (kind: Pending['kind'], ticketId: string, number: number) =>
    setPending([...pendingRef.current, { kind, ticketId, number, until: Date.now() + UNDO_MS }]);
  const setCount = (staffCount: number) => void run(() => call<SetStaffCountRequest>(c.functions, FUNCTION_NAMES.setStaffCount, { staffCount }));
  const setLimit = (queueLimit: number) => void run(() => call<SetQueueLimitRequest>(c.functions, FUNCTION_NAMES.setQueueLimit, { queueLimit }));
  const last = pending[pending.length - 1];

  return (
    <div className="stf rc">
      <main className="rc-main">
        <header className="rc-head">
          <img src="/brand/mg-symbol.svg" alt="明治学院大学" height={28} />
          <h1>職員個別相談の受付</h1>
          <span className={`rc-state${stateOk ? ' ok' : ''}`}>{stateText}</span>
        </header>
        {error && (
          <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}

        <section className="rc-next" aria-label="次の方">
          <div className="col">
            <span className="rc-soft">次の方</span>
            {next ? (
              <>
                <span className="rc-no num">{no(next.number)}</span>
                <span>{nameOf(next.ticketId)}</span>
                <span className="rc-soft">{detailOf(next.ticketId)}</span>
              </>
            ) : (
              <span className="rc-none">待っている方はいません</span>
            )}
          </div>
          <div className="rc-call">
            <button className="stf-go" onClick={callNext} disabled={busy || !open || !next || full}>
              次の方を呼ぶ
            </button>
            {!open ? (
              <span className="rc-soft">開場するとお呼びできます。</span>
            ) : (
              full && next && <span className="rc-soft">呼出中が{calling.length}組です。相談開始か保留にすると呼べます。</span>
            )}
          </div>
        </section>

        <h2 className="stf-h2">
          呼出中 <span className="num">{calling.length}組</span>
        </h2>
        {calling.length === 0 && <p className="rc-soft">呼び出している方はいません。</p>}
        {calling.map((e) => {
          const t = byId.get(e.ticketId);
          const elapsed = now - e.since.toMillis();
          return (
            <section key={e.ticketId} className="rc-row" aria-label={`${no(e.number)} 呼出中`}>
              <div className="col">
                <span className="rc-who">
                  <b className="num">{no(e.number)}</b>
                  <span>{nameOf(e.ticketId)}</span>
                </span>
                <span className="rc-sub">
                  呼出から <span className="num">{formatDuration(elapsed)}</span>
                  {t?.arrivingAt ? ' · 向かっています' : ''} · {detailOf(e.ticketId)}
                </span>
                {t?.memo && <span className="rc-sub">「{t.memo}」</span>}
                {elapsed > CALL_WARN_MS && <b className="rc-sub">3分たちました。口頭でも呼んでください。</b>}
              </div>
              <div className="rc-acts">
                <button className="rc-btn" onClick={() => later('skip', e.ticketId, e.number)}>
                  来ないので保留
                </button>
                <button className="rc-btn main" onClick={() => later('start', e.ticketId, e.number)}>
                  相談開始
                </button>
              </div>
            </section>
          );
        })}

        <div className="rc-set">
          <div className="stf-set">
            <span className="grow col">
              <b>職員の人数</b>
              <span className="small">同時に呼べる組数と、待ち時間の目安に使います</span>
            </span>
            <button className="icon-btn" aria-label="職員を1人減らす" disabled={busy || count <= countRange.min} onClick={() => setCount(count - 1)}>
              <Icon name="minus" />
            </button>
            <output className="num stf-limit" aria-label={`職員 ${count}人`}>
              {count}
            </output>
            <button className="icon-btn" aria-label="職員を1人増やす" disabled={busy || count >= countRange.max} onClick={() => setCount(count + 1)}>
              <Icon name="plus" />
            </button>
          </div>
          <div className="stf-set">
            <span className="grow col">
              <b>新しい受付を一時停止する</b>
              <span className="small">止めても、並んでいる方はお呼びできます</span>
            </span>
            <Switch
              label="新しい受付を一時停止する"
              checked={s.paused}
              disabled={busy}
              onChange={(paused) => void run(() => call<SetSlotPausedRequest>(c.functions, FUNCTION_NAMES.setSlotPaused, { paused }))}
            />
          </div>
          <div className="stf-set">
            <b className="grow">待ちの上限（組）</b>
            <button className="icon-btn" aria-label={`上限を${limitRange.step}減らす`} disabled={busy || s.queueLimit <= limitRange.min} onClick={() => setLimit(s.queueLimit - limitRange.step)}>
              <Icon name="minus" />
            </button>
            <output className="num stf-limit">{s.queueLimit}</output>
            <button className="icon-btn" aria-label={`上限を${limitRange.step}増やす`} disabled={busy || s.queueLimit >= limitRange.max} onClick={() => setLimit(s.queueLimit + limitRange.step)}>
              <Icon name="plus" />
            </button>
          </div>
          <button
            className="stf-leave"
            disabled={busy || q.serving.length > 0}
            onClick={() => void run(() => call(c.functions, FUNCTION_NAMES.releaseAssignment))}
          >
            この端末での受付をやめる（列は残ります）
          </button>
          {q.serving.length > 0 && <p className="small p">呼出中の方がいる間は、受付をやめられません。</p>}
        </div>
      </main>

      <aside className="rc-side" aria-label="列の様子">
        <section>
          <h2 className="stf-h2 between">
            待っている方 <b className="stf-count num">{q.waiting.length}組</b>
          </h2>
          {q.waiting.length === 0 && <p className="rc-soft">いません</p>}
          {q.waiting.map((e) => (
            <div key={e.ticketId} className="stf-qrow">
              <span className="stf-qno num">{no(e.number)}</span>
              <span className="grow col">
                <span>{nameOf(e.ticketId)}</span>
                <span className="stf-qsub">
                  {detailOf(e.ticketId)}
                  {byId.get(e.ticketId)?.memo ? `「${byId.get(e.ticketId)!.memo}」` : ''}
                </span>
              </span>
            </div>
          ))}
        </section>
        <section>
          <h2 className="stf-h2 between">
            保留中 <b className="stf-count num">{holds.length}組</b>
          </h2>
          {holds.length === 0 && <p className="rc-soft">いません</p>}
          {holds.map((h) => {
            const left = h.returnDeadline.toMillis() - now;
            return (
              <div key={h.ticketId} className="stf-holdrow">
                <span className="grow col">
                  <span>
                    <b className="num">{no(h.number)}</b> {nameOf(h.ticketId)}
                  </span>
                  <span className="stf-holdmeta">{left > 0 ? `あと ${formatDuration(left)} で無効になります` : '期限が過ぎました'}</span>
                </span>
                <button
                  className="stf-pillbtn"
                  disabled={busy || !open || left <= 0}
                  onClick={() => void run(() => call<ReturnTicketRequest>(c.functions, FUNCTION_NAMES.returnTicket, { ticketId: h.ticketId }))}
                >
                  列に戻す
                </button>
              </div>
            );
          })}
        </section>
        <section>
          <h2 className="stf-h2 between">
            対応終了 <b className="stf-count num">{done.length}組</b>
          </h2>
          {done.slice(0, DONE_ROWS).map((t) => (
            <div key={t.id} className="stf-qrow rc-soft">
              <span className="stf-qno num">{no(t.number)}</span>
              <span>{t.callName}さん</span>
            </div>
          ))}
        </section>
      </aside>

      {last && (
        <div className="rc-snack" role="status">
          <span className="grow">
            {no(last.number)} を{last.kind === 'start' ? '対応終了' : '保留'}にしました
          </span>
          <button onClick={() => setPending(pendingRef.current.filter((p) => p.ticketId !== last.ticketId))}>
            <Icon name="undo" size={20} />
            取り消す
          </button>
        </div>
      )}
    </div>
  );
}
