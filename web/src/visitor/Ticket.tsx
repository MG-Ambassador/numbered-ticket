// V-04 整理券モニター、V-05 呼出通知、V-06 キャンセル、V-07 スキップ復帰の案内、V-08 画面を消さない
import { useEffect, useRef, useState } from 'react';
import {
  CANCELABLE_TICKET_STATES,
  FACULTY_SLOT_ID,
  FUNCTION_NAMES,
  RECEPTION_BOOTH,
  aheadOf,
  estimateWaitMinutes,
  formatDuration,
  paths,
  type BoardDoc,
  type SlotDoc,
  type TicketDoc,
  type TicketRequest,
} from '@nt/shared';
import { call, errorMessage } from '../lib/api';
import { navigate, useDoc, useNow } from '../lib/hooks';
import { clockJst } from '../lib/jst';
import { Chip, Header, Icon, Loading, Logo, Notice, Switch } from '../ui';
import { OtherTicketBand } from './OtherTicketBand';
import type { VisitorContext } from './VisitorApp';

const BASE_TITLE = document.title;

/** ブラウザからは端末の音量も消音モードも変えられないので、手順を示してテストの音を鳴らす */
const SOUND_HELP = {
  vol: '本体の側面にある音量ボタン（＋）を押して、音を大きくしてください。いまテストの音を鳴らしました。',
  mute: 'iPhone は本体左側の着信/消音スイッチを切り替えてください（オレンジ色が見えると消音中です）。アクションボタンの機種は、コントロールセンターから消音モードを切ってください。Android は音量ボタンを押し、表示されたベルのアイコンでマナーモードを切ってください。いまテストの音を鳴らしました。',
} as const;

const hhmm = clockJst;

/** 受付に来てもらう列（職員相談・単一型）か。ブース番号はない */
const isReception = (t: TicketDoc) => t.slotId === FACULTY_SLOT_ID && t.booth === RECEPTION_BOOTH;

/** 案内先（例: 学生相談 A-3 / 職員相談の受付） */
function boothText(t: TicketDoc): string {
  if (isReception(t)) return '職員相談の受付';
  if (t.slotId === FACULTY_SLOT_ID) return t.booth ? `職員相談 ブース ${t.booth}` : '職員相談のブース';
  return t.booth ? `学生相談 ${t.booth}` : '学生相談のブース';
}

/** 「〜へ」。ブース番号の後ろだけ空ける */
const towards = (t: TicketDoc) => `${boothText(t)}${isReception(t) ? '' : ' '}へ`;

export function TicketView({ ctx, ticketId, onDone }: { ctx: VisitorContext; ticketId: string; onDone: () => void }) {
  const { c, eid, event } = ctx;
  const ticket = useDoc<TicketDoc>(c.db, paths.ticket(eid, ticketId));
  const t = ticket.status === 'ok' ? ticket.data : null;
  const board = useDoc<BoardDoc>(c.db, paths.board(eid));
  // ticket の到着を待たずに枠を購読するため、発券時に覚えた slotId を先に使う（ticket が届いたらそちらを優先）
  const slot = useDoc<SlotDoc>(c.db, t ? paths.slot(eid, t.slotId) : ctx.slotHint ? paths.slot(eid, ctx.slotHint) : null);
  const now = useNow();
  const alerts = useCallAlerts(t);
  const wake = useWakeLock();
  const [confirmCancel, setConfirmCancel] = useState(false);
  /** 「音量を上げる」「消音モードを切る」で開いている手順 */
  const [soundHelp, setSoundHelp] = useState<keyof typeof SOUND_HELP | null>(null);

  if (ticket.status === 'loading') return <Loading />;
  if (!t) {
    return (
      <main className="page">
        <Header eyebrow="整理券 · YOUR TICKET" />
        <Notice kind="warn" icon="alert">
          整理券を読み込めませんでした。
        </Notice>
        <button className="btn" onClick={onDone}>
          相談をえらぶ
        </button>
      </main>
    );
  }

  if (t.state === 'completed' && isReception(t)) {
    // 受付方式は、受付で「相談開始」を押した時点で完了になる（相談はこのあと始まる）
    return (
      <main className="page door">
        <Logo variant="ring" height={64} className="door-ring" />
        <div className="seal" aria-label="受付済みの印">
          受付済
        </div>
        <h1 className="display">
          受付が
          <br />
          済みました
        </h1>
        <p className="p small">このあと職員がご案内します。この整理券のお役目はここまでです。</p>
        <span className="dfo">DO FOR OTHERS</span>
        <div className="grow" />
        <OtherTicketBand zone={ctx.zone} />
        <button className="btn2" onClick={onDone}>
          相談の案内に戻る
        </button>
      </main>
    );
  }

  if (t.state === 'completed') {
    return (
      <main className="page door">
        <Logo variant="ring" height={64} className="door-ring" />
        <div className="seal" aria-label="完了の印">
          完了
        </div>
        <h1 className="display">
          ご相談
          <br />
          ありがとうございました
        </h1>
        <p className="p small">またキャンパスでお会いできるのを楽しみにしています。</p>
        <span className="dfo">DO FOR OTHERS</span>
        <div className="grow" />
        <button className="btn" onClick={onDone}>
          ほかの相談を見る
        </button>
      </main>
    );
  }

  if (t.state === 'expired' || t.state === 'canceled') {
    return (
      <main className="page">
        <Header eyebrow="整理券 · YOUR TICKET" />
        <div className="card pad">
          <span className="tk-no">
            <span style={{ fontSize: 20 }}>No.</span>
            <b style={{ color: 'var(--p-ink-faint)' }}>{t.number}</b>
          </span>
          <div>
            <Chip kind="void">{t.state === 'canceled' ? 'キャンセルしました' : 'この整理券は使えなくなりました'}</Chip>
          </div>
          <p className="p small">
            {t.state === 'canceled'
              ? '聞きたいことのメモも削除しました。'
              : 'お越しいただける時間を過ぎました。'}
            あらためて整理券をお受け取りいただけます。
          </p>
        </div>
        <div className="grow" />
        <button className="btn" onClick={onDone}>
          相談をえらび直す
        </button>
      </main>
    );
  }

  const b = board.status === 'ok' ? board.data?.slots[t.slotId] : undefined;
  const ahead = b ? aheadOf(b, t.number) : null;
  const est = b && ahead !== null ? estimateWaitMinutes(b, ahead) : null;
  const s = slot.status === 'ok' ? slot.data : null;
  const dest = t.slotId === FACULTY_SLOT_ID ? '職員相談' : s?.kind === 'student' ? `学生相談${s.location ? ` ${s.location}` : ''} · ${s.profile.nickname}（${s.profile.department}）` : '学生相談';
  const left = t.returnDeadline ? t.returnDeadline.toMillis() - now : 0;
  /** 保留の残りが3分以下 */
  const urgent = left <= 180_000;
  const cancelable = (CANCELABLE_TICKET_STATES as readonly string[]).includes(t.state);

  return (
    <main className="page">
      <Header eyebrow="整理券 · YOUR TICKET" num={t.number} />
      <OtherTicketBand zone={ctx.zone} />
      <div className={`card hero${t.state === 'skipped' ? ' on-hold' : ''}`}>
        {t.state === 'skipped' && (
          <div className={`hold-band${urgent ? ' urgent' : ''}`} role="timer" aria-label="保留の残り時間">
            <span className="hold-label">
              <Icon name="alert" size={20} />
              保留中
            </span>
            <b className="hold-time">{formatDuration(left)}</b>
          </div>
        )}
        <div className="tk-top">
          <div className="between" style={{ alignItems: 'flex-start' }}>
            <div className="col" style={{ gap: 2 }}>
              <span className="tk-no">
                <span style={{ fontSize: 20, fontWeight: 500 }}>No.</span>
                <b>{t.number}</b>
              </span>
              <span className="hl">{t.callName}さん</span>
            </div>
            {t.state === 'skipped' ? (
              <div className={`seal hold${urgent ? ' urgent' : ''}`} aria-label="保留の印">
                保留
              </div>
            ) : (
              <div className="seal" aria-label="受付の印">
                受付
              </div>
            )}
          </div>
          <div className="col" style={{ gap: 2 }}>
            <span className="eyebrow">ご案内先</span>
            <span className="hl">{dest}</span>
          </div>
          <div>
            {t.state === 'waiting' && <Chip kind="waiting">お待ちください</Chip>}
            {t.state === 'calling' && (
              <Chip kind="calling" icon="bell">
                お呼び出し中
              </Chip>
            )}
            {t.state === 'in_progress' && <Chip kind="progress">ご相談中</Chip>}
            {t.state === 'skipped' && (
              <Chip kind="skipped" icon="clock">
                {towards(t)}お越しください
              </Chip>
            )}
          </div>
        </div>
        <div className="tear" aria-hidden="true" />
        <div className="tk-bottom" aria-live="polite">
          {t.state === 'waiting' && (
            <>
              <div className="col">
                <span className="small">前にお待ちの方</span>
                <span>
                  {ahead === null ? (
                    '—'
                  ) : ahead > 0 ? (
                    <>
                      あと <b className="big">{ahead}</b> 組
                    </>
                  ) : (
                    <b className="big" style={{ fontSize: 20 }}>
                      次の番です
                    </b>
                  )}
                </span>
              </div>
              <div className="col">
                <span className="small">目安の待ち時間</span>
                <span>
                  {est === null ? (
                    '—'
                  ) : est > 0 ? (
                    <>
                      およそ <b className="big">{est}</b> 分
                    </>
                  ) : (
                    <b className="big" style={{ fontSize: 20 }}>
                      まもなく
                    </b>
                  )}
                </span>
              </div>
              <span className="small span2">発券 {hhmm(t.createdAt.toMillis())} · 順番が来たら、この画面でお知らせします。目安の時間は前後します。</span>
            </>
          )}
          {t.state === 'calling' && (
            <>
              <p className="p span2">
                <b style={{ fontWeight: 500 }}>{towards(t)}</b>お越しください。
              </p>
              <button className="btn2 span2" onClick={alerts.reopen}>
                <Icon name="bell" size={16} />
                お呼び出しの画面を開く
              </button>
            </>
          )}
          {t.state === 'in_progress' && <p className="p span2">{boothText(t)} でご相談中です。</p>}
          {t.state === 'skipped' && (
            <p className="p span2">
              お呼びしましたが、お姿が見えなかったため保留にしています。
              {left > 0 ? (
                <>
                  あと <b className="num" style={{ fontWeight: 500 }}>{formatDuration(left)}</b>（保留から{event.skipReturnMinutes}分）のうちに {towards(t)}お越しいただければ、スタッフが列に戻してご案内します（番号の順にお呼びします）。
                </>
              ) : (
                'お越しいただける時間を過ぎました。まもなくこの整理券は使えなくなります。'
              )}
            </p>
          )}
        </div>
      </div>

      {(t.state === 'waiting' || t.state === 'skipped') && (
        <Notice kind="info" icon="phone">
          画面を閉じたりロックしたりすると、お呼び出しが届きません。この画面を開いたままお待ちください。お待ちのあいだ、ほかの企画をご覧いただけます。
        </Notice>
      )}

      <div className="panel">
        <div>
          <span className="row">
            <Icon name="phone" />
            <span>画面を消さない</span>
          </span>
          <Switch label="画面を消さない" checked={wake.on} onChange={wake.toggle} />
        </div>
        {wake.note && (
          <p className="small p" style={{ padding: '0 16px 10px' }}>
            {wake.note}
          </p>
        )}
        <hr />
        <div>
          <span className="row">
            <Icon name="vol" />
            <span>音で知らせる</span>
          </span>
          <Switch
            label="音で知らせる"
            checked={alerts.sound}
            onChange={(v) => {
              alerts.setSound(v);
              if (!v) setSoundHelp(null);
            }}
          />
        </div>
        {alerts.sound && (
          <>
            <div className="sound-help">
              {(['vol', 'mute'] as const).map((k) => (
                <button
                  key={k}
                  className="btn2 sm"
                  aria-expanded={soundHelp === k}
                  aria-controls="sound-help-text"
                  onClick={() => {
                    const open = soundHelp !== k;
                    setSoundHelp(open ? k : null);
                    if (open) alerts.test();
                  }}
                >
                  {k === 'vol' ? '音量を上げる' : '消音モードを切る'}
                </button>
              ))}
            </div>
            {soundHelp && (
              <p className="small p" id="sound-help-text" style={{ padding: '0 16px 12px' }}>
                {SOUND_HELP[soundHelp]}
              </p>
            )}
          </>
        )}
      </div>

      <div className="grow" />
      <button className="btn2" onClick={() => navigate(`${ctx.zone.base}/slots`)}>
        <Icon name="users" size={16} />
        {t.slotId === FACULTY_SLOT_ID ? '相談の案内を見る' : 'ほかの相談員の様子を見る'}
      </button>
      {cancelable && (
        <button className="quiet" onClick={() => setConfirmCancel(true)}>
          この整理券をキャンセルする
        </button>
      )}

      {confirmCancel && <CancelConfirm ctx={ctx} ticketId={ticketId} number={t.number} onClose={() => setConfirmCancel(false)} />}
      {t.state === 'skipped' && alerts.showHold && (
        <HoldBanner t={t} left={left} onAck={alerts.ackHold} />
      )}
      {t.state === 'calling' && alerts.showCall && (
        <CallBanner
          t={t}
          nickname={s?.kind === 'student' ? s.profile.nickname : null}
          skipReturnMinutes={event.skipReturnMinutes}
          onAck={async () => {
            alerts.ack();
            // 「いま向かいます」をスタッフの画面に伝える。失敗しても案内は続ける
            await call<TicketRequest>(c.functions, FUNCTION_NAMES.markArriving, { ticketId }).catch(() => {});
          }}
        />
      )}
    </main>
  );
}

function CallBanner({ t, nickname, skipReturnMinutes, onAck }: { t: TicketDoc; nickname: string | null; skipReturnMinutes: number; onAck: () => void }) {
  const faculty = t.slotId === FACULTY_SLOT_ID;
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => btn.current?.focus(), []);
  return (
    <div className="call" role="alertdialog" aria-modal="true" aria-labelledby="call-title" aria-describedby="call-desc">
      <div className="between">
        <span className="eyebrow">
          <Icon name="bell" size={16} />
          お呼び出し · NOW CALLING
        </span>
        <Logo variant="symbol" tone="white" />
      </div>
      <div className="col" style={{ marginTop: 12, gap: 2 }}>
        <span id="call-title" style={{ fontSize: 26, lineHeight: '38px', fontWeight: 500, letterSpacing: '.04em' }}>
          {t.callName}さん
          <br />
          お呼び出しです
        </span>
        <span className="hl">整理券 No.{t.number}</span>
      </div>
      <div className="call-win">
        <span className="eyebrow" style={{ color: 'var(--p-ink)' }}>
          {isReception(t) ? '職員相談 · RECEPTION' : faculty ? '職員相談 · BOOTH' : '学生相談 · BOOTH'}
        </span>
        <b>{t.booth ?? '—'}</b>
        {nickname && (
          <span className="small" style={{ color: 'var(--p-ink)' }}>
            相談員 {nickname}
          </span>
        )}
      </div>
      <p className="p" id="call-desc">
        {towards(t)}お越しください。
      </p>
      <div className="grow" />
      <button ref={btn} className="btn-on-ink" onClick={onAck}>
        いま向かいます
      </button>
      <p className="on-ink-soft">間に合わなかった場合も、{skipReturnMinutes}分以内にお越しいただければ、番号の順にご案内します。</p>
    </div>
  );
}

/** 保留に変わった瞬間の全画面シート（呼出と同じ作り） */
function HoldBanner({ t, left, onAck }: { t: TicketDoc; left: number; onAck: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => btn.current?.focus(), []);
  return (
    <div className="call hold-sheet" role="alertdialog" aria-modal="true" aria-labelledby="hold-title" aria-describedby="hold-desc">
      <div className="between">
        <span className="eyebrow">
          <Icon name="alert" size={16} />
          保留 · ON HOLD
        </span>
        <Logo variant="symbol" tone="white" />
      </div>
      <div className="col" style={{ marginTop: 12, gap: 2 }}>
        <span id="hold-title" style={{ fontSize: 26, lineHeight: '38px', fontWeight: 500, letterSpacing: '.04em' }}>
          {t.callName}さん
          <br />
          保留になりました
        </span>
        <span className="hl">整理券 No.{t.number}</span>
      </div>
      <div className="hold-clock">
        <span className="eyebrow">残り時間</span>
        <b className="num">{formatDuration(left)}</b>
      </div>
      <p className="p" id="hold-desc">
        お呼びしましたが、お姿が見えませんでした。あと <b className="num">{formatDuration(left)}</b> のうちに {towards(t)}お越しください。
      </p>
      <div className="grow" />
      <button ref={btn} className="btn-on-ink" onClick={onAck}>
        わかりました
      </button>
      <p className="on-ink-soft">お越しいただければ、スタッフが列に戻してご案内します（番号の順にお呼びします）。</p>
    </div>
  );
}

function CancelConfirm({ ctx, ticketId, number, onClose }: { ctx: VisitorContext; ticketId: string; number: number; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cancel() {
    setBusy(true);
    try {
      await call<TicketRequest>(ctx.c.functions, FUNCTION_NAMES.cancelTicket, { ticketId });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <div className="scrim">
      <div className="sheet" role="alertdialog" aria-modal="true" aria-labelledby="cc-title">
        <div className="grip" />
        <span className="hl" id="cc-title">
          整理券 No.{number} をキャンセルしますか
        </span>
        <p className="p small">キャンセルすると、この順番には戻れません。聞きたいことのメモもすぐに消えます。</p>
        {error && (
          <Notice kind="danger" icon="alert">
            {error}
          </Notice>
        )}
        <button className="btn2 danger" onClick={cancel} disabled={busy}>
          キャンセルする
        </button>
        <button className="btn" onClick={onClose} disabled={busy}>
          整理券を持ったまま待つ
        </button>
      </div>
    </div>
  );
}

// ---- V-05 呼出通知: 全画面バナー・タブ名・振動・音（画面を開いている間のみ） ------------

function useCallAlerts(t: TicketDoc | null) {
  const [sound, setSoundState] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  /** 「いま向かいます」を押した呼出（calledAt で区別。復帰して呼ばれ直したらまた出す） */
  const [ackedAt, setAckedAt] = useState<number | null>(null);
  const calledAt = t?.state === 'calling' ? (t.calledAt?.toMillis() ?? 0) : null;
  const prev = useRef<number | null>(null);
  /** 保留（skippedAt で区別。復帰してまた保留になったらまた出す） */
  const skippedAt = t?.state === 'skipped' ? (t.skippedAt?.toMillis() ?? 0) : null;
  const [holdAckedAt, setHoldAckedAt] = useState<number | null>(null);
  const prevHold = useRef<number | null>(null);

  useEffect(() => {
    if (skippedAt !== null && skippedAt !== prevHold.current) {
      try {
        navigator.vibrate?.([500, 200, 500, 200, 500]);
      } catch {
        /* 振動できない端末（iOS） */
      }
      if (audio.current) beep(audio.current);
    }
    prevHold.current = skippedAt;
  }, [skippedAt]);

  useEffect(() => {
    if (calledAt !== null && calledAt !== prev.current) {
      try {
        navigator.vibrate?.([300, 150, 300, 150, 300]);
      } catch {
        /* 振動できない端末（iOS） */
      }
      if (audio.current) beep(audio.current);
    }
    prev.current = calledAt;
  }, [calledAt]);

  useEffect(() => {
    document.title = calledAt !== null && t ? `【呼出】No.${t.number}` : skippedAt !== null && t ? `【保留】No.${t.number}` : BASE_TITLE;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [calledAt, skippedAt, t]);

  function setSound(on: boolean) {
    setSoundState(on);
    if (on) {
      // iOS は利用者の操作の中で作らないと鳴らない
      audio.current ??= new AudioContext();
      void audio.current.resume();
      beep(audio.current, 1);
    }
    if (!on) {
      void audio.current?.close();
      audio.current = null;
    }
  }

  /** テストの音（利用者の操作の中で呼ぶので iOS でも鳴る） */
  function test() {
    if (!audio.current) return;
    void audio.current.resume();
    beep(audio.current, 1);
  }

  const arrived = !!t?.arrivingAt;
  return {
    sound,
    setSound,
    test,
    showCall: calledAt !== null && ackedAt !== calledAt && !arrived,
    showHold: skippedAt !== null && holdAckedAt !== skippedAt,
    ackHold: () => setHoldAckedAt(skippedAt),
    ack: () => setAckedAt(calledAt),
    reopen: () => setAckedAt(null),
  };
}

function beep(ctx: AudioContext, times = 3): void {
  try {
    for (let i = 0; i < times; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.1;
      o.connect(g);
      g.connect(ctx.destination);
      const at = ctx.currentTime + i * 0.35;
      o.start(at);
      o.stop(at + 0.2);
    }
  } catch {
    /* 音が出せない環境 */
  }
}

// ---- V-08 画面を消さない（Wake Lock） ------------------------------------------------

function useWakeLock() {
  const [on, setOn] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const lock = useRef<WakeLockSentinel | null>(null);

  async function acquire() {
    try {
      lock.current = await navigator.wakeLock.request('screen');
      setNote(null);
    } catch {
      setNote('この端末では画面を消さない設定が使えません。端末の設定で自動ロックを長くしてください。');
      setOn(false);
    }
  }

  // ほかのアプリから戻ると解除されているので取り直す
  useEffect(() => {
    if (!on) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && (!lock.current || lock.current.released)) void acquire();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [on]);

  useEffect(() => () => void lock.current?.release(), []);

  function toggle(v: boolean) {
    setOn(v);
    if (v) {
      if (!('wakeLock' in navigator)) {
        setNote('この端末では画面を消さない設定が使えません。端末の設定で自動ロックを長くしてください。');
        setOn(false);
        return;
      }
      void acquire();
    } else {
      void lock.current?.release();
      lock.current = null;
      setNote(null);
    }
  }
  return { on, note, toggle };
}
