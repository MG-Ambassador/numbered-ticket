// A-02 イベント設定（作成・変更）
import { useState, type FormEvent } from 'react';
import { DEFAULTS, EVENT_KINDS, EVENT_KIND_LABELS, eventHasFaculty, eventHasStudents, isReceptionEvent, staffCountOf, type CreateEventResponse, type EventKind, type EventSettings } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { Notice } from '../ui';
import { AIcon } from './AIcon';
import type { AdminEvent } from './Console';
import type { AdminSession } from './session';
import { fromJstInput, toJstInput } from './time';

const KIND_DESC: Record<EventKind, { title: string; text: string }> = {
  booth: { title: 'ブース型（学生個別相談）', text: '学生ごとのブースに並びます。職員相談はありません。' },
  single: { title: '単一型（職員個別相談）', text: '全学で1つの列に並びます。職員は端末を持たず、受付の1台で全員分を管理します。学生ブースは登録できません。' },
};
/** 既存のイベント（種類を持たない）の表示。学生・職員の両方を受け付ける */
const legacyKindText = (e: AdminEvent) => (eventHasStudents(e) && eventHasFaculty(e) ? '学生相談・職員相談の両方（種類の指定なし）' : EVENT_KIND_LABELS[e.kind!]);

const DEFAULT_THEMES = ['入試・選抜方法', '学部・学科の学び', '学生生活', '就職・資格', '費用・奨学金', 'その他'];

export function EventForm({ session, event, onSaved, onCancel }: { session: AdminSession; event: AdminEvent | null; onSaved: (eid?: string) => void; onCancel?: () => void }) {
  const [title, setTitle] = useState(event?.title ?? '');
  const [opensAt, setOpensAt] = useState(event ? toJstInput(event.opensAt.toMillis()) : '');
  const [closesAt, setClosesAt] = useState(event ? toJstInput(event.closesAt.toMillis()) : '');
  const [consult, setConsult] = useState(event?.consultMinutes ?? DEFAULTS.consultMinutes);
  const [skip, setSkip] = useState(event?.skipReturnMinutes ?? DEFAULTS.skipReturnMinutes);
  const [themes, setThemes] = useState((event?.themes ?? DEFAULT_THEMES).join('\n'));
  const [kind, setKind] = useState<EventKind | null>(null);
  const [staffCount, setStaffCount] = useState(event ? staffCountOf(event) : DEFAULTS.staffCount.default);
  const [initialCount] = useState(staffCount);
  /** 受付の1台で管理する単一型だけ、職員の人数を決める */
  const reception = isReceptionEvent(event ?? { kind: kind ?? undefined });
  const countRange = DEFAULTS.staffCount;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** 閉場後の削除が済んだ回は、名前しか変えられない */
  const purged = event?.state === 'purged';
  const closed = event?.state === 'closed';

  async function submit(e: FormEvent) {
    e.preventDefault();
    const common = {
      title: title.trim(),
      opensAt: fromJstInput(opensAt),
      closesAt: fromJstInput(closesAt),
      consultMinutes: consult,
      skipReturnMinutes: skip,
      themes: themes
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean),
      // 当日は受付の画面からも変わるので、ここで変えたときだけ送る
      ...(reception && (!event || staffCount !== initialCount) ? { staffCount } : {}),
    };
    setBusy(true);
    setMsg(null);
    try {
      if (event) {
        // 種類は作成時に固定（送らない）。削除済みの回は名前だけ
        await session.api({ op: 'updateEvent', eid: event.id, settings: purged ? { title: common.title } : common });
        setMsg({ ok: true, text: '保存しました。' });
        onSaved();
      } else {
        if (!kind) return;
        const settings: EventSettings = { kind, ...common };
        const res = await session.api<CreateEventResponse>({ op: 'createEvent', settings });
        onSaved(res.eid);
      }
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const valid = purged ? !!title.trim() : title.trim() && opensAt && closesAt && closesAt > opensAt && (event || kind) && (!reception || (Number.isInteger(staffCount) && staffCount >= countRange.min && staffCount <= countRange.max));
  /** 開場前の回で閉場時刻がもう過ぎていると、開場せずにそのまま閉場する */
  const pastClose = event?.state === 'scheduled' || !event ? !!closesAt && Date.parse(fromJstInput(closesAt)) <= Date.now() : false;
  return (
    <form className="list" onSubmit={submit}>
      {event ? (
        <div className="field">
          <span className="label">種類（作成後は変えられません）</span>
          <span className="kind-fixed">
            <AIcon name="check" />
            種類: {legacyKindText(event)}
          </span>
        </div>
      ) : (
        <div className="field" role="radiogroup" aria-label="イベントの種類（作成後は変えられません）">
          <span className="label">イベントの種類（作成後は変えられません）</span>
          <div className="kinds">
            {EVENT_KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} aria-label={KIND_DESC[k].title} aria-describedby={`kind-${k}-d`} className="kind" onClick={() => setKind(k)}>
                <AIcon name={kind === k ? 'check' : k === 'booth' ? 'grid' : 'ppl'} />
                <b>{KIND_DESC[k].title}</b>
                <span id={`kind-${k}-d`}>{KIND_DESC[k].text}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor="e-title">
          名前（管理画面での表示。60文字まで）
        </label>
        <input id="e-title" className="in" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="2027年3月 オープンキャンパス" />
      </div>
      {purged ? (
        <p className="small p">閉場後の削除が済んでいるため、名前だけ変えられます。開場・閉場の時刻や相談の設定は変えられません。</p>
      ) : (
        <>
      {closed && (
        <Notice kind="info" icon="alert">
          閉場から1時間（削除まで）は設定を変えられます。時刻を変えても、開場には戻りません。開場に戻すときは、ダッシュボードの「もう一度開場する」を使ってください。
        </Notice>
      )}
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="field grow">
          <label className="label" htmlFor="e-open">
            開場（JST）
          </label>
          <input id="e-open" className="in" type="datetime-local" value={opensAt} onChange={(e) => setOpensAt(e.target.value)} />
        </div>
        <div className="field grow">
          <label className="label" htmlFor="e-close">
            閉場（JST）
          </label>
          <input id="e-close" className="in" type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
        </div>
      </div>
      <p className="small p">開場時刻になると自動で受付が始まり、閉場時刻に残りの整理券を無効にして問診メモを消します。閉場の1時間後に統計を残して削除します。開場後に開場時刻をあとへ変えると、入場した方がいなければ開場前に戻ります。</p>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <div className="field grow">
          <label className="label" htmlFor="e-consult">
            1組の相談時間（分）
          </label>
          <input id="e-consult" className="in" type="number" min={1} max={60} value={consult} onChange={(e) => setConsult(Number(e.target.value))} />
        </div>
        <div className="field grow">
          <label className="label" htmlFor="e-skip">
            保留から復帰できる時間（分）
          </label>
          <input id="e-skip" className="in" type="number" min={1} max={60} value={skip} onChange={(e) => setSkip(Number(e.target.value))} />
        </div>
      </div>
      {reception && (
        <div className="field">
          <label className="label" htmlFor="e-staff">
            職員の人数（{countRange.min}〜{countRange.max}人）
          </label>
          <input id="e-staff" className="in" type="number" min={countRange.min} max={countRange.max} value={staffCount} onChange={(e) => setStaffCount(Number(e.target.value))} />
          <p className="small p">同時に相談できる組数です。待ち時間の目安にも使います。当日も受付の画面から変えられます。職員ごとの番号やブース分けはありません。</p>
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor="e-themes">
          相談テーマ（1行に1つ。20個まで、各20文字まで）
        </label>
        <textarea id="e-themes" className="ta" rows={6} value={themes} onChange={(e) => setThemes(e.target.value)} />
      </div>
        </>
      )}
      {pastClose && !purged && (
        <Notice kind="warn" icon="alert">
          閉場時刻がいまより前です。このままだと、開場せずにすぐ閉場します。
        </Notice>
      )}
      {msg && (
        <Notice kind={msg.ok ? 'ok' : 'danger'} icon={msg.ok ? 'check' : 'alert'}>
          {msg.text}
        </Notice>
      )}
      <div className="row">
        {onCancel && (
          <button type="button" className="btn2" onClick={onCancel}>
            やめる
          </button>
        )}
        <button className="btn grow" type="submit" disabled={busy || !valid}>
          {event ? '保存する' : '作成する'}
        </button>
      </div>
    </form>
  );
}
