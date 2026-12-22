// スタッフの列の操作（S-03〜S-09）。
// 学生スタッフはスマートフォン、教員スタッフはブースの PC で使う。どちらも「いまやることは大きなボタン1つ」で、
// 段階ごとに画面の色が変わる（呼ぶ＝紙、迎える＝菜の花の黄、相談中＝墨に反転）。幅が広い画面では右に列とメモを出す。
import { useEffect, useRef, useState } from 'react';
import { collection, query, where } from 'firebase/firestore';
import {
  ACTIVE_TICKET_STATES,
  DEFAULTS,
  FACULTY_SLOT_ID,
  FUNCTION_NAMES,
  consultWarnMinutes,
  formatDuration,
  isPastLastCall,
  paths,
  type BoardDoc,
  type CallNextResponse,
  type QueueDoc,
  type ServingEntry,
  type SetQueueLimitRequest,
  type SetSlotPausedRequest,
  type SkippedEntry,
  type SlotDoc,
  type TicketDoc,
  type TicketRequest,
} from '@nt/shared';
import { call, errorMessage } from '../lib/api';
import { useDoc, useKeepAwake, useNow, useQuery } from '../lib/hooks';
import { Header, Icon, Loading, Notice, Switch } from '../ui';
import type { StaffContext } from './StaffApp';
import './staff.css';

/** S-06: 完了・保留は5秒待ってから送る（そのあいだに取り消せる。ほかの場所を押すとすぐ送る） */
const UNDO_MS = 5000;
/** S-04: 呼出3分超で口頭呼出を促す。相談は目安の1.5倍（consultWarnMinutes）で区切りを促す */
const CALL_WARN_MS = 3 * 60_000;
/** 教員相談の列は長いので、先頭から何組まで出すか */
const FACULTY_ROWS = 10;

type Ticket = TicketDoc & { id: string };
interface Pending {
  kind: 'complete' | 'skip';
  ticketId: string;
  number: number;
  until: number;
}
type Phase = 'idle' | 'calling' | 'serving' | 'done';
type Sheet = 'queue' | 'settings' | null;

export function Queue({ ctx }: { ctx: StaffContext }) {
  const { c, eid, uid, role, event, staff } = ctx;
  const slotId = role === 'faculty' ? FACULTY_SLOT_ID : staff.slotId!;
  const isFaculty = slotId === FACULTY_SLOT_ID;
  const myBooth = isFaculty ? staff.booth : null;

  const slot = useDoc<SlotDoc>(c.db, paths.slot(eid, slotId));
  const queue = useDoc<QueueDoc>(c.db, paths.queue(eid, slotId));
  const board = useDoc<BoardDoc>(c.db, paths.board(eid));
  // 担当の列の有効な整理券（学年・テーマ・問診メモ）。ルールは slotId だけで担当かを判定する
  const tickets = useQuery<TicketDoc>(
    query(collection(c.db, paths.tickets(eid)), where('slotId', '==', slotId), where('state', 'in', [...ACTIVE_TICKET_STATES])),
    `tickets:${eid}:${slotId}`,
  );
  const now = useNow(500);
  useKeepAwake();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [holdSel, setHoldSel] = useState<string | null>(null);
  const [returned, setReturned] = useState<Record<string, true>>({});
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  const primaryRef = useRef<() => void>(() => {});

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorMessage(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  // S-06: 5秒たったら送る。画面を離れるときは待たずに送る
  function send(p: Pending) {
    const name = p.kind === 'complete' ? FUNCTION_NAMES.completeConsult : FUNCTION_NAMES.skipTicket;
    void run(() => call<TicketRequest>(c.functions, name, { ticketId: p.ticketId }));
  }
  /** 取り消しの帯以外を押したら、待たずに送って次へ進む */
  function commitNow() {
    const p = pendingRef.current;
    if (!p) return;
    setPending(null);
    send(p);
  }
  useEffect(() => {
    if (!pending) return;
    const id = setTimeout(() => {
      setPending(null);
      send(pending);
    }, Math.max(0, pending.until - Date.now()));
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);
  useEffect(
    () => () => {
      if (pendingRef.current) send(pendingRef.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  [],
  );
  // PC: 何も選んでいないときの Enter で大きなボタンを押す
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      const t = document.activeElement;
      if (t && t !== document.body) return;
      e.preventDefault();
      primaryRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (slot.status === 'loading' || queue.status === 'loading') return <Loading />;
  const s = slot.status === 'ok' ? slot.data : null;
  const q = queue.status === 'ok' ? queue.data : null;

  // 管理者が担当を強制解除した（A-05）。occupant が自分でなくなると列は読めなくなる
  if (!s || !q || (s.kind === 'student' && s.occupant?.uid !== uid)) {
    return (
      <main className="page">
        <Header eyebrow="スタッフ · STAFF" />
        <Notice kind="warn" icon="alert">
          この枠の担当が外されました。管理者に確認のうえ、担当を選び直してください。
        </Notice>
        <button className="btn" onClick={() => void run(() => call(c.functions, FUNCTION_NAMES.releaseAssignment))} disabled={busy}>
          担当を選び直す
        </button>
      </main>
    );
  }

  const byId = new Map<string, Ticket>(tickets.status === 'ok' ? tickets.data.map((t) => [t.id, t]) : []);
  const bs = board.status === 'ok' ? board.data?.slots[slotId] : undefined;
  // 自分が対応中の1組。staffUid が null なのは前の担当が強制解除された（管理画面で呼んだ）整理券で、引き継げる
  const current: ServingEntry | undefined =
    q.serving.find((e) => e.staffUid === uid) ?? q.serving.find((e) => e.staffUid === null && (!isFaculty || e.booth === myBooth));
  const curTicket = current ? byId.get(current.ticketId) : undefined;
  // 保留中の方。教員相談は、自分のブースに呼んだ方だけ（来場者はそのブースへ戻ってくる）
  const holds = q.skipped.filter((e) => !isFaculty || byId.get(e.ticketId)?.booth === myBooth).sort((a, b) => a.number - b.number);
  const range = isFaculty ? DEFAULTS.facultyQueueLimit : DEFAULTS.studentQueueLimit;
  const open = event.state === 'open';
  const next = q.waiting[0];
  const nextTicket = next ? byId.get(next.ticketId) : undefined;

  const phase: Phase =
    pending?.kind === 'complete' ? 'done' : !current || pending?.kind === 'skip' ? 'idle' : current.state === 'calling' ? 'calling' : 'serving';
  const elapsed = current ? now - current.since.toMillis() : 0;
  const warnMinutes = consultWarnMinutes(s.consultMinutes ?? event.consultMinutes);
  const callLate = phase === 'calling' && elapsed > CALL_WARN_MS;
  const over = phase === 'serving' && elapsed > warnMinutes * 60_000;

  const pauseText =
    bs?.status === 'paused' ? (bs.pauseReason === 'global' ? '会場全体の受付停止中' : bs.pauseReason === 'limit' ? '上限に達したため受付停止中' : '新しい受付を停止中') : null;
  // 担当が止めていなくても、待ち時間の目安が閉場までの残り時間を超えると新しい受付は止まる
  const lastCall = open && !pauseText && !!bs && isPastLastCall(bs, event.closesAt.toMillis(), now);
  const statusLine = `${!open ? '開場前' : pauseText ?? (lastCall ? '最終受付を過ぎたため受付終了' : '受付中')} · 上限 ${s.queueLimit}組`;
  const title = s.kind === 'student' ? `学生相談${s.location ? ` ${s.location}` : ''} · ${s.profile.nickname}` : `教員相談 · ブース ${myBooth ?? ''}`;
  const whereTo = s.kind === 'student' ? (s.location ? `ブース ${s.location}` : 'ブース') : `ブース ${myBooth ?? ''}`;
  const nameOf = (t: Ticket | undefined) => (t ? `${t.callName}さん` : '');
  const themesOf = (t: Ticket | undefined) => (t && t.themes.length ? t.themes.join('・') : 'テーマの回答なし');

  const callNext = () => void run(() => call<undefined, CallNextResponse>(c.functions, FUNCTION_NAMES.callNext));
  const start = (ticketId: string) => void run(() => call<TicketRequest>(c.functions, FUNCTION_NAMES.startConsult, { ticketId }));
  const primary = () => {
    if (busy || pending) return;
    if (phase === 'idle') {
      if (open && next) callNext();
    } else if (phase === 'calling' && current) start(current.ticketId);
    else if (phase === 'serving' && current) setPending({ kind: 'complete', ticketId: current.ticketId, number: current.number, until: Date.now() + UNDO_MS });
  };
  primaryRef.current = sheet || holdSel ? () => {} : primary;
  const hold = () => {
    if (!current || busy || pending) return;
    setPending({ kind: 'skip', ticketId: current.ticketId, number: current.number, until: Date.now() + UNDO_MS });
  };

  // ---- 保留から戻られた方 ----
  const sel = holds.find((h) => h.ticketId === holdSel) ?? null;
  const selTicket = sel ? byId.get(sel.ticketId) : undefined;
  // すぐ始められるのは、対応中がなく、戻られた方が列の誰よりも先に発券していたときだけ（番号の小さい順は崩さない）
  const canStartNow = !!sel && phase === 'idle' && !pending && open && (!next || sel.number < next.number);
  const returnTicket = async (h: SkippedEntry) => {
    await call<TicketRequest>(c.functions, FUNCTION_NAMES.returnTicket, { ticketId: h.ticketId });
    setReturned((r) => ({ ...r, [h.ticketId]: true }));
  };
  const backToQueue = (h: SkippedEntry) => {
    setHoldSel(null);
    void run(() => returnTicket(h));
  };
  const startNow = (h: SkippedEntry) => {
    setHoldSel(null);
    void run(async () => {
      await returnTicket(h);
      const res = await call<undefined, CallNextResponse>(c.functions, FUNCTION_NAMES.callNext);
      // ほかのブースが先に呼んでいたら、呼んだ方（列の先頭）のまま迎える画面にする
      if (res.ticketId === h.ticketId) await call<TicketRequest>(c.functions, FUNCTION_NAMES.startConsult, { ticketId: h.ticketId });
      else setError(`No.${h.number} さんはほかのブースが先にお呼びしました。いまは No.${res.number} さんをお呼びしています。`);
    });
  };

  // ---- 表示 ----
  const shown = phase === 'calling' || phase === 'serving' ? curTicket : phase === 'idle' ? nextTicket : undefined;
  const shownNo = phase === 'calling' || phase === 'serving' ? current?.number : next?.number;
  const steps = ['呼ぶ', '迎える', '相談する'];
  const stepIdx = phase === 'idle' ? 0 : phase === 'calling' ? 1 : 2;
  const waitingRows = isFaculty ? q.waiting.slice(0, FACULTY_ROWS) : q.waiting;
  const otherBooths = isFaculty ? boothsOf(q, s, myBooth) : [];

  const queueList = (
    <div className="stf-list">
      {holds.map((h) => {
        const t = byId.get(h.ticketId);
        const left = h.returnDeadline.toMillis() - now;
        return (
          <div key={h.ticketId} className="stf-holdrow">
            <span className="grow col">
              <span>
                <b className="num">No.{h.number}</b> {nameOf(t)}
              </span>
              <span className="stf-holdmeta">保留中 · {left > 0 ? `あと ${formatDuration(left)} で無効になります` : '期限が過ぎました'}</span>
            </span>
            <button className="stf-pillbtn" disabled={left <= 0} onClick={() => { setSheet(null); setHoldSel(h.ticketId); }}>
              戻られた
            </button>
          </div>
        );
      })}
      {q.waiting.length === 0 && holds.length === 0 && <p className="small p">お待ちの方はいません。</p>}
      {waitingRows.map((e) => {
        const t = byId.get(e.ticketId);
        return (
          <div key={e.ticketId} className="stf-qrow">
            <span className="stf-qno num">No.{e.number}</span>
            <span className="grow col">
              <span>
                {nameOf(t)} <span className="stf-qsub">{t?.grade ?? '学年の回答なし'}{returned[e.ticketId] ? ' · 保留から' : ''}</span>
              </span>
              <span className="stf-qsub">
                {themesOf(t)}
                {t?.memo ? `「${t.memo}」` : ''}
              </span>
            </span>
          </div>
        );
      })}
      {q.waiting.length > waitingRows.length && <p className="small p">ほか {q.waiting.length - waitingRows.length}組（全学の教員相談の列）</p>}
    </div>
  );

  return (
    <div className={`stf ph-${phase}${over ? ' over' : ''}`}>
      <section className="stf-stage" aria-label="いまの操作">
        <header className="stf-head">
          <img src={phase === 'serving' ? '/brand/mg-symbol-white.svg' : '/brand/mg-symbol.svg'} alt="明治学院大学" height={28} />
          <div className="grow col">
            <span className="stf-title">{title}</span>
            <span className="stf-status">{statusLine}</span>
          </div>
          <button className="stf-icon" aria-label="列の設定" onClick={() => setSheet('settings')}>
            <Icon name="sliders" size={22} />
          </button>
        </header>
        <ol className="stf-steps" aria-label="操作の段階">
          {steps.map((l, i) => (
            <li key={l} className={`${i <= stepIdx && phase !== 'done' ? 'on' : ''}${i === stepIdx ? ' cur' : ''}`} aria-current={i === stepIdx ? 'step' : undefined}>
              <i />
              {l}
            </li>
          ))}
        </ol>
        {error && (
          <div className="stf-error">
            <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
              {error}
            </Notice>
          </div>
        )}

        <main className="stf-main" aria-live="polite">
          {phase === 'done' ? (
            <>
              <div className="stf-seal" aria-hidden="true">
                完了
              </div>
              <p className="stf-done-t">おつかれさまでした</p>
              <p className="stf-done-p">No.{pending?.number} の相談を終えました。画面のどこかを押すと、次の方を呼ぶ画面に進みます。</p>
            </>
          ) : (
            <>
              <span className="stf-eyebrow">
                {phase === 'idle' ? (next ? '次にお呼びする方 · NEXT' : 'お待ちの方はいません') : phase === 'calling' ? '呼出中 · CALLING' : '相談中 · IN SESSION'}
              </span>
              {phase === 'serving' ? (
                <>
                  <span className="stf-big num">{formatDuration(elapsed)}</span>
                  <span className="stf-sub1">
                    No.{current?.number} · {nameOf(curTicket)}
                  </span>
                </>
              ) : (
                <>
                  <span className="stf-big num">{shownNo ? `No.${shownNo}` : '—'}</span>
                  <span className="stf-name">
                    {nameOf(shown)}
                    {phase === 'idle' && next && returned[next.ticketId] ? '（保留から）' : ''}
                  </span>
                  <span className="stf-sub2">
                    {phase === 'idle'
                      ? next
                        ? !open
                          ? '開場するとお呼びできます'
                          : `${shown?.grade ?? '学年の回答なし'} · 押すと来場者の画面に「${whereTo} へお越しください」と届きます`
                        : '整理券が発券されると、ここに出ます'
                      : `呼出から ${formatDuration(elapsed)} · ${whereTo} へご案内中${curTicket?.arrivingAt ? ' · 向かっています' : ''}`}
                  </span>
                </>
              )}
              {shown && (
                <div className="stf-memo">
                  <span className="stf-memo-h">聞きたいこと · MEMO</span>
                  <p>
                    {shown.grade ?? '学年の回答なし'} · {themesOf(shown)}
                  </p>
                  <p className="soft">{shown.memo ? `「${shown.memo}」` : 'メモはありません'}</p>
                </div>
              )}
              {(callLate || over) && (
                <div className={`stf-warn${over ? ' strong' : ''}`}>
                  <Icon name="clock" size={20} />
                  {over ? `${warnMinutes}分を過ぎました。区切りをお願いします` : '3分たちました。口頭でも呼んでください'}
                </div>
              )}
            </>
          )}
        </main>

        <footer className="stf-foot">
          {phase !== 'done' && (
            <>
              {phase === 'idle' &&
                holds.map((h) => {
                  const left = h.returnDeadline.toMillis() - now;
                  if (left <= 0) return null;
                  return (
                    <button key={h.ticketId} className="stf-holdp" onClick={() => setHoldSel(h.ticketId)}>
                      <Icon name="pause" size={20} />
                      <span className="grow">
                        保留中 No.{h.number} {nameOf(byId.get(h.ticketId))} · あと {formatDuration(left)}
                      </span>
                      <span>戻られたら ›</span>
                    </button>
                  );
                })}
              <button className="stf-go" onClick={primary} disabled={busy || (phase === 'idle' && (!open || !next))}>
                {phase === 'idle' ? '次の方を呼ぶ' : phase === 'calling' ? '来ました・相談を始める' : '相談を終える'}
                <kbd>Enter</kbd>
              </button>
              <div className="stf-foot-row">
                <button className="stf-q stf-phone-only" onClick={() => setSheet('queue')}>
                  <Icon name="users" size={20} />
                  お待ち {q.waiting.length}組{holds.length > 0 ? ` · 保留 ${holds.length}` : ''}
                </button>
                {(phase === 'calling' || phase === 'serving') && (
                  <button className="stf-q stf-u" onClick={hold} disabled={busy}>
                    {phase === 'calling' ? 'いらっしゃらない（保留にする）' : '保留にする'}
                  </button>
                )}
              </div>
            </>
          )}
          {pending && (
            <div className="stf-undo" role="status">
              <span className="grow">
                {pending.kind === 'complete' ? '間違えて押したときは' : `No.${pending.number} を保留にしました`}
              </span>
              <button onClick={() => setPending(null)}>
                <Icon name="undo" size={20} />
                取り消す
              </button>
              <i style={{ width: `${Math.max(0, ((pending.until - now) / UNDO_MS) * 100)}%` }} />
            </div>
          )}
        </footer>
        {pending && <button className="stf-skip" aria-label="取り消さずに次へ進む" onClick={commitNow} />}
      </section>

      <aside className="stf-aside" aria-label="列とメモ">
        <div className="between">
          <h2 className="stf-h2">{isFaculty ? 'お待ちの方（全学で共通）' : 'お待ちの方'}</h2>
          <span className="small">
            <b className="stf-count num">{q.waiting.length}</b> 組 / 上限 {s.queueLimit}
          </span>
        </div>
        {queueList}
        {isFaculty && otherBooths.length > 0 && (
          <div>
            <h2 className="stf-h2">ブース</h2>
            <div className="stf-booths">
              {otherBooths.map((b) => (
                <div key={b.id} className={`stf-booth b-${b.state}`}>
                  <b>
                    {b.id}
                    {b.mine ? ' 自分' : ''}
                  </b>
                  <span>{b.state === 'calling' ? '呼出中' : b.state === 'serving' ? '相談中' : '待機'}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {!current && !pending && (
          <button className="stf-leave" disabled={busy} onClick={() => void run(() => call(c.functions, FUNCTION_NAMES.releaseAssignment))}>
            {isFaculty ? 'ブースを離れる（列は残ります）' : '担当を外れる（列は残ります）'}
          </button>
        )}
      </aside>

      {sheet === 'queue' && (
        <Modal label="お待ちの方" onClose={() => setSheet(null)}>
          <div className="between">
            <h2 className="stf-sheet-t">お待ちの方 {q.waiting.length}組</h2>
            <button className="stf-icon" aria-label="閉じる" onClick={() => setSheet(null)}>
              <Icon name="x" size={22} />
            </button>
          </div>
          {queueList}
        </Modal>
      )}

      {sheet === 'settings' && (
        <Modal label="列の設定" onClose={() => setSheet(null)}>
          <div className="between">
            <h2 className="stf-sheet-t">列の設定{isFaculty ? '（全学の教員相談）' : ''}</h2>
            <button className="stf-icon" aria-label="閉じる" onClick={() => setSheet(null)}>
              <Icon name="x" size={22} />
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
            <b className="grow">待ちの上限</b>
            <button
              className="icon-btn"
              aria-label={`上限を${range.step}減らす`}
              disabled={busy || s.queueLimit <= range.min}
              onClick={() => void run(() => call<SetQueueLimitRequest>(c.functions, FUNCTION_NAMES.setQueueLimit, { queueLimit: s.queueLimit - range.step }))}
            >
              <Icon name="minus" />
            </button>
            <span className="num stf-limit">{s.queueLimit}</span>
            <button
              className="icon-btn"
              aria-label={`上限を${range.step}増やす`}
              disabled={busy || s.queueLimit >= range.max}
              onClick={() => void run(() => call<SetQueueLimitRequest>(c.functions, FUNCTION_NAMES.setQueueLimit, { queueLimit: s.queueLimit + range.step }))}
            >
              <Icon name="plus" />
            </button>
          </div>
          {pauseText && <p className="small p">いまの状態: {pauseText}</p>}
          <button
            className="stf-leave"
            disabled={busy || !!current || !!pending}
            onClick={() => {
              setSheet(null);
              void run(() => call(c.functions, FUNCTION_NAMES.releaseAssignment));
            }}
          >
            {isFaculty ? 'ブースを離れる（列は残ります）' : '担当を外れる（列は残ります）'}
          </button>
          {(current || pending) && <p className="small p">対応中の方がいる間は、担当を外れられません。</p>}
        </Modal>
      )}

      {sel && (
        <Modal label={`No.${sel.number} さんが戻られましたか`} onClose={() => setHoldSel(null)} center={isFaculty}>
          <span className="stf-ret-eb">保留から戻る · RETURN</span>
          <h2 className="stf-sheet-t">
            No.{sel.number} {nameOf(selTicket)}が戻られましたか
          </h2>
          <p className="small p">
            {selTicket?.grade ?? '学年の回答なし'} · {themesOf(selTicket)}
            {selTicket?.memo ? `「${selTicket.memo}」` : ''}
            <br />
            あと {formatDuration(sel.returnDeadline.toMillis() - now)} を過ぎると、この整理券は使えなくなります。
          </p>
          <div className="col" style={{ gap: 8, marginTop: 8 }}>
            {canStartNow && (
              <button className="stf-go md" disabled={busy} onClick={() => startNow(sel)}>
                {isFaculty ? 'このブースで相談をすぐ始める' : 'この方の相談をすぐ始める'}
              </button>
            )}
            <button className="stf-go md outline" disabled={busy || sel.returnDeadline.toMillis() <= now} onClick={() => backToQueue(sel)}>
              待ち列に戻す（番号順の位置へ）
            </button>
            <button className="stf-q" style={{ alignSelf: 'center' }} onClick={() => setHoldSel(null)}>
              まだいらっしゃらない
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** 下から出るシート（幅の広い画面と center では中央のダイアログ）。背景を押すか Esc で閉じる */
function Modal({ label, onClose, center, children }: { label: string; onClose: () => void; center?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="stf-scrim" onClick={onClose} />
      <div className={`stf-sheet${center ? ' center' : ''}`} role="dialog" aria-modal="true" aria-label={label}>
        <div className="stf-grab" aria-hidden="true" />
        {children}
      </div>
    </>
  );
}

interface BoothView {
  id: string;
  state: 'idle' | 'calling' | 'serving';
  mine: boolean;
}

/** 教員相談のブースの様子（教員スタッフのブースと、本部の PC が受け持つブース） */
function boothsOf(q: QueueDoc, s: SlotDoc, myBooth: string | null): BoothView[] {
  const ids = new Set<string>();
  q.booths.forEach((b) => b.booth && ids.add(b.booth));
  if (s.kind === 'faculty') (s.adminBooths ?? []).forEach((b) => ids.add(b));
  if (myBooth) ids.add(myBooth);
  return [...ids]
    .sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }))
    .map((id) => {
      const e = q.serving.find((x) => x.booth === id);
      return { id, mine: id === myBooth, state: !e ? 'idle' : e.state === 'calling' ? 'calling' : 'serving' };
    });
}
