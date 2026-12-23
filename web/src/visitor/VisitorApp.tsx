// 来場者の画面（V-01〜V-08）。パス: / 入場ゲート、/slots 相談の選択、/ticket 整理券。
// 学生相談は /student、職員相談は /office の下に同じ3つがある（zone.ts）
import { useEffect, useState } from 'react';
import { VISITOR_PATHS, paths, type EnterEventResponse, type EventDoc, type VisitorDoc } from '@nt/shared';
import { clients, type Clients } from '../firebase';
import { navigate, useAuthState, useDoc, usePath } from '../lib/hooks';
import { clockJst } from '../lib/jst';
import { useQrCode } from '../lib/qrCode';
import { Header, Loading } from '../ui';
import { Gate } from './Gate';
import { Slots } from './Slots';
import { TicketView } from './Ticket';
import { readZone, writeZone, type Zone } from './zone';

export interface VisitorContext {
  c: Clients;
  zone: Zone;
  eid: string;
  uid: string;
  event: EventDoc;
  /** 有効な整理券（1端末1枚） */
  activeTicketId: string | null;
  /** slotId を渡すと、整理券の読み込み前から枠を購読できる */
  openTicket: (ticketId: string, slotId?: string) => void;
  /** 見ている整理券の枠（前回覚えたもの。なければ null） */
  slotHint: string | null;
}

/** 最後に見ていた整理券の枠（ticket の到着を待たずに枠を購読するための手がかり）。`整理券|枠` で覚える */
function readLastSlot(zone: Zone, ticketId: string | null): string | null {
  const [tid, sid] = (readZone(zone, 'lastSlot') ?? '').split('|');
  return ticketId && tid === ticketId && sid ? sid : null;
}

export function VisitorApp({ zone }: { zone: Zone }) {
  const c = clients(zone.surface);
  const path = usePath();
  const auth = useAuthState(c.auth);
  const eid = auth.claims.role === 'visitor' && typeof auth.claims.eid === 'string' ? auth.claims.eid : null;
  const uid = auth.user?.uid ?? null;
  const event = useDoc<EventDoc>(c.db, eid ? paths.event(eid) : null);
  const visitor = useDoc<VisitorDoc>(c.db, eid && uid ? paths.visitor(eid, uid) : null);
  const [lastTicket, setLastTicket] = useState<string | null>(() => readZone(zone, 'lastTicket'));
  // 受付終了・開始前の画面から、別のイベントの入場コードで入り直す
  const [reenter, setReenter] = useState(false);
  // QR のコードは、前回の入場の記録より必ず優先する（前回の相談の画面が開いてしまわないように）
  const [qr, clearQr] = useQrCode(7);
  /** 入場できたイベント。クレームが切り替わるまで前のイベントの画面を出さない */
  const [entering, setEntering] = useState<string | null>(null);
  useEffect(() => {
    if (entering && entering === eid) setEntering(null);
  }, [entering, eid]);

  const activeTicketId = visitor.status === 'ok' ? (visitor.data?.activeTicketId ?? null) : null;

  // もう一方の相談の画面に「整理券があります」と出すための記録
  const closesAt = event.status === 'ok' && event.data?.state === 'open' ? event.data.closesAt.toMillis() : null;
  const visitorReady = visitor.status === 'ok';
  useEffect(() => {
    if (visitorReady) writeZone(zone, 'active', activeTicketId && closesAt ? String(closesAt) : null);
  }, [zone, visitorReady, activeTicketId, closesAt]);

  // 有効な整理券があれば、それを「見ている整理券」にする（別の画面で発券した場合も追いかける）
  useEffect(() => {
    if (activeTicketId && activeTicketId !== lastTicket) {
      writeZone(zone, 'lastTicket', activeTicketId);
      setLastTicket(activeTicketId);
    }
  }, [zone, activeTicketId, lastTicket]);

  const openTicket = (ticketId: string, slotId?: string) => {
    if (slotId) writeZone(zone, 'lastSlot', `${ticketId}|${slotId}`);
    writeZone(zone, 'lastTicket', ticketId);
    setLastTicket(ticketId);
    navigate(`${zone.base}/ticket`);
  };
  const forgetTicket = () => {
    writeZone(zone, 'lastTicket', null);
    setLastTicket(null);
    navigate(`${zone.base}/slots`);
  };
  const onEntered = (r: EnterEventResponse, code: string) => {
    setEntering(r.eid);
    // 別の URL の相談だった（URL を分ける前の QR、手入力）。その相談の画面で入り直す。この URL で発券済みの方はそのまま
    const base = r.kind ? VISITOR_PATHS[r.kind] : '';
    if (base !== zone.base && !(zone.id === 'root' && r.activeTicketId)) {
      location.replace(`${base || '/'}#code=${code}`);
      return;
    }
    setReenter(false);
    clearQr();
    if (r.activeTicketId) openTicket(r.activeTicketId);
    else forgetTicket();
  };

  if (!auth.ready || (entering && entering !== eid)) return <Loading />;

  // 入場前（またはクレームのイベントが読めない＝消された）
  const ev = event.status === 'ok' ? event.data : null;
  const entered = !!eid && event.status === 'ok' && !!ev && ev.state !== 'purged';
  /** 記録に残っているのが別の種類の相談（この URL では出さない） */
  const wrongZone = zone.id !== 'root' && !!ev?.kind && ev.kind !== zone.id;
  if (qr || reenter || wrongZone || !eid || event.status === 'error' || (event.status === 'ok' && (!ev || ev.state === 'purged'))) {
    return (
      <Gate
        key={qr?.seq ?? 0}
        c={c}
        zone={zone}
        qrCode={qr?.code ?? null}
        onEntered={onEntered}
        onBack={
          entered && !wrongZone
            ? () => {
                clearQr();
                setReenter(false);
              }
            : undefined
        }
      />
    );
  }
  if (event.status === 'loading' || visitor.status === 'loading' || !ev || !uid) return <Loading />;

  if (ev.state === 'closed') {
    return (
      <main className="page">
        <Header eyebrow="個別相談 · CONSULTATION" />
        <div className="card pad">
          <h1 className="t2">本日の受付は終了しました</h1>
          <p className="p">ご来場ありがとうございました。ご相談中の方は、そのまま最後までご相談ください。聞きたいことのメモは削除しました。</p>
          <button type="button" className="btn2" style={{ marginTop: 16 }} onClick={() => setReenter(true)}>
            別の入場コードで入る
          </button>
        </div>
      </main>
    );
  }
  if (ev.state === 'scheduled') {
    return (
      <main className="page">
        <Header eyebrow="個別相談 · CONSULTATION" />
        <div className="card pad">
          <h1 className="t2">まもなく受付を始めます</h1>
          <p className="p">
            受付開始は <b className="num">{clockJst(ev.opensAt.toMillis())}</b> です。この画面を開いたままお待ちください。
          </p>
          <button type="button" className="btn2" style={{ marginTop: 16 }} onClick={() => setReenter(true)}>
            別の入場コードで入る
          </button>
        </div>
      </main>
    );
  }

  const ctx: VisitorContext = { c, zone, eid, uid, event: ev, activeTicketId, openTicket, slotHint: readLastSlot(zone, lastTicket) };

  if (path === `${zone.base}/ticket` && lastTicket) {
    return <TicketView ctx={ctx} ticketId={lastTicket} onDone={forgetTicket} />;
  }
  if (path !== `${zone.base}/slots`) {
    // ゲートや整理券のパスに来たら、整理券があれば整理券へ、なければ一覧へ
    return <Redirect to={`${zone.base}${activeTicketId ? '/ticket' : '/slots'}`} />;
  }
  return <Slots ctx={ctx} />;
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return <Loading />;
}
