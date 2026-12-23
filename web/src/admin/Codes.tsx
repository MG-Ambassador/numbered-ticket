// A-03 コードの表示・再発行。表示も再発行も auditLog に残る
import { Fragment, useEffect, useRef, useState } from 'react';
import { entryUrl, eventHasFaculty, eventHasStudents, formatCode, isReceptionEvent, staffLoginUrl, type ViewCodesResponse } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { Notice } from '../ui';
import type { AdminEvent } from './Console';
import { Card } from './Card';
import { useConfirm } from './Confirm';
import { QrView, downloadQr } from './QrView';
import type { AdminSession } from './session';

export function Codes({ session, event }: { session: AdminSession; event: AdminEvent }) {
  const [codes, setCodes] = useState<ViewCodesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const { confirm, element } = useConfirm();
  const eidRef = useRef(event.id);
  eidRef.current = event.id;

  // イベントが切り替わったら、前のイベントのコード・QR を残さない
  useEffect(() => {
    setCodes(null);
    setError(null);
    setCopied(null);
  }, [event.id]);

  async function act(fn: () => Promise<ViewCodesResponse>) {
    const reqEid = event.id;
    setError(null);
    try {
      const res = await fn();
      if (eidRef.current !== reqEid) return;
      setCodes(res);
    } catch (e) {
      if (eidRef.current !== reqEid) return;
      setError(errorMessage(e));
    }
  }

  const hasStudents = eventHasStudents(event);
  const hasFaculty = eventHasFaculty(event);
  const reception = isReceptionEvent(event);
  const reissue = (kind: 'entry' | 'faculty' | 'slot', slotId?: string, label?: string) =>
    confirm({
      title:
        kind === 'entry' ? '入場コードを作り直しますか' : kind === 'faculty' ? `${reception ? '受付' : '職員'}のスタッフコードを作り直しますか` : `「${label}」のスタッフコードを作り直しますか`,
      body:
        kind === 'entry'
          ? 'ポスターの QR と7桁が使えなくなります。貼り替えシールの準備をしてから行ってください。すでに入場した来場者はそのまま使えます。'
          : 'いまの QR と8桁ではログインできなくなります。新しくログインするスタッフには新しいコードを伝えてください。ログイン済みの端末はそのまま使えます。',
      confirmLabel: '作り直す',
      danger: true,
      run: () => act(() => session.api<ViewCodesResponse>({ op: 'reissueCode', eid: event.id, kind, ...(slotId ? { slotId } : {}) })),
    });

  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(text));
  const copyButton = (text: string) => (
    <button className="btn2" onClick={() => copy(text)}>
      {copied === text ? 'コピーしました' : 'URL をコピー'}
    </button>
  );
  /** コード1つ分: 番号・URL・QR */
  const codeRow = (r: { label: string; code: string | null; url: string | null; file: string; onReissue: () => void }) => (
    <div className="code-row">
      <div className="code-txt">
        <span>{r.label}</span>
        <b className="big num">{r.code ? formatCode(r.code) : '—'}</b>
        {r.url && <code className="memo code-url">{r.url}</code>}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {r.url && copyButton(r.url)}
          {r.url && (
            <button className="btn2" onClick={() => void downloadQr(r.url!, `${r.file}.png`)}>
              QR を保存
            </button>
          )}
          <button className="btn2" onClick={r.onReissue}>
            {r.code ? '作り直す' : '作る'}
          </button>
        </div>
      </div>
      {r.url && <QrView text={r.url} label={`${r.label}の QR コード`} />}
    </div>
  );
  const loginUrl = (code: string | null) => (code ? staffLoginUrl(location.origin, code) : null);

  return (
    <Card title="入場コードとスタッフコード" aside="表示すると操作の記録に残ります。人に見られない場所で開いてください。">
      {element}
      {error && (
        <Notice kind="danger" icon="alert">
          {error}
        </Notice>
      )}
      {!codes ? (
        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => session.api<ViewCodesResponse>({ op: 'viewCodes', eid: event.id }))}>
          コードを表示する
        </button>
      ) : (
        <>
          <span className="hl">来場者用（ポスター）</span>
          <p className="small p">会場のポスターに載せる QR と7桁です。URL は、いま開いている管理画面のアドレスで作っています。公開用のアドレスで開いてから使ってください。</p>
          <div className="panel">
            {codeRow({
              label: `入場コード（7桁${event.kind === 'single' ? '・職員相談' : event.kind === 'booth' ? '・学生相談' : ''}）`,
              code: codes.entryCode,
              url: entryUrl(location.origin, codes.entryCode, event.kind),
              file: `入場_${event.title}`,
              onReissue: () => reissue('entry'),
            })}
          </div>

          <span className="hl" style={{ marginTop: 8 }}>スタッフログイン用</span>
          <p className="small p">
            QR を読むと、そのままログインします。<b>ポスターには載せず、担当の人にだけ見せてください。</b>
            {hasStudents && '学生枠は枠ごとに違うコードで、その枠だけを操作できます。'}
          </p>
          {hasFaculty && codes.facultyCode && (
            <div className="panel">
              {codeRow({
                label: reception ? '受付のスタッフコード（8桁・受付の端末1台で使います）' : '職員のスタッフコード（8桁・職員共通）',
                code: codes.facultyCode,
                url: loginUrl(codes.facultyCode),
                file: `スタッフログイン_${reception ? '受付' : '職員'}`,
                onReissue: () => reissue('faculty'),
              })}
            </div>
          )}
          {hasStudents &&
            (codes.slotCodes.length === 0 ? (
              <p className="small p">学生枠がまだありません。枠を登録すると、ここにコードが出ます。</p>
            ) : (
              <div className="panel">
                {codes.slotCodes.map((s, i) => (
                  <Fragment key={s.slotId}>
                    {i > 0 && <hr />}
                    {codeRow({
                      label: s.label || s.slotId,
                      code: s.code,
                      url: loginUrl(s.code),
                      file: `スタッフログイン_${s.label || s.slotId}`,
                      onReissue: () => reissue('slot', s.slotId, s.label || s.slotId),
                    })}
                  </Fragment>
                ))}
              </div>
            ))}
          <div className="field">
            <span className="label">スタッフログインの URL（コードを手で入力する場合）</span>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <code className="memo code-url grow">{staffLoginUrl(location.origin)}</code>
              {copyButton(staffLoginUrl(location.origin))}
            </div>
          </div>
          <button className="quiet" style={{ alignSelf: 'flex-start' }} onClick={() => setCodes(null)}>
            コードを隠す
          </button>
        </>
      )}
    </Card>
  );
}
