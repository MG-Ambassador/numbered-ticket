// V-01 入場ゲート。QR のコード（lib/qrCode.ts が URL から取り出したもの）があれば、そのまま照合する
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { signInAnonymously } from 'firebase/auth';
import { FUNCTION_NAMES, digitsOnly, formatCode, type EnterEventRequest, type EnterEventResponse } from '@nt/shared';
import type { Clients } from '../firebase';
import { call, toApiError } from '../lib/api';
import type { Zone } from './zone';
import { Brand, FudamaruMark, Icon, Logo, Notice } from '../ui';

const TITLES: Record<Zone['id'], string> = { root: '個別相談', booth: '学生個別相談', single: '職員個別相談' };

export function Gate({
  c,
  zone,
  qrCode,
  onEntered,
  onBack,
}: {
  c: Clients;
  zone: Zone;
  /** QR から来たコード。null なら手入力を待つ */
  qrCode: string | null;
  onEntered: (r: EnterEventResponse, code: string) => void;
  /** すでに入場している相談へ戻る（QR のコードが使えなかったときなど） */
  onBack?: (() => void) | undefined;
}) {
  const [code, setCode] = useState(qrCode ?? '');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(qrCode !== null);
  const started = useRef(false);

  async function enter(digits: string) {
    if (digits.length !== 7) {
      setError('7桁の数字をご入力ください。');
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const user = c.auth.currentUser ?? (await signInAnonymously(c.auth)).user;
      const res = await call<EnterEventRequest, EnterEventResponse>(c.functions, FUNCTION_NAMES.enterEvent, { code: digits });
      // クレーム（eid, role）を付けたのでトークンを取り直す。onIdTokenChanged で画面が切り替わる
      await user.getIdToken(true);
      onEntered(res, digits);
    } catch (e) {
      const err = toApiError(e);
      if (err.reason === 'rateLimited') {
        setError('掲示の数字と異なっています。会場のポスターにある7桁を確かめるか、QRコードを読み取ってください。');
      } else if (err.reason === 'wrongCode') {
        setError('掲示の数字と少し異なっているようです。会場のポスターにある7桁をご確認ください。');
      } else {
        setError(err.message);
      }
      setChecking(false);
    }
  }

  // QR から来たときは、そのまま照合する
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (qrCode) void enter(qrCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!checking) void enter(code);
  }

  if (checking) {
    return (
      <main className="page">
        <div className="loading" role="status">
          <FudamaruMark size={48} className="fudamaru-wait" />
          <span className="eyebrow">ENTRY</span>
          <span className="hl">確認しています</span>
          <span className="small">そのまま少しお待ちください。</span>
        </div>
      </main>
    );
  }

  return (
    <main className="page" style={{ alignItems: 'center', gap: 22, paddingTop: 36 }}>
      <div className="between" style={{ alignSelf: 'stretch' }}>
        <Logo variant="lockup-2line" height={30} />
        <Brand size="lg" />
      </div>
      <div className="arch" aria-hidden="true">
        <svg width="120" height="128" viewBox="0 0 140 150" fill="none" stroke="#232121" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M70 150V62" /><path d="M70 110c-14-6-24-18-26-32" /><path d="M70 96c14-4 24-14 28-28" /><path d="M44 150V86" /><path d="M96 150V80" />
          <circle cx="70" cy="52" r="7" /><circle cx="60" cy="44" r="5" /><circle cx="80" cy="44" r="5" /><circle cx="70" cy="36" r="5" />
          <circle cx="44" cy="78" r="5" /><circle cx="38" cy="70" r="4" /><circle cx="50" cy="70" r="4" />
          <circle cx="96" cy="72" r="5" /><circle cx="90" cy="64" r="4" /><circle cx="102" cy="64" r="4" />
        </svg>
      </div>
      <div className="col center" style={{ alignItems: 'center', gap: 6 }}>
        <span className="eyebrow">OPEN CAMPUS</span>
        <h1 className="display">{TITLES[zone.id]}</h1>
        <p className="small p">整理券を受け取って、順番をお待ちいただけます。</p>
      </div>
      <form className="field" style={{ width: '100%' }} onSubmit={submit} noValidate>
        <label className="label" htmlFor="v-code">
          入場コード
        </label>
        <input
          id="v-code"
          className="code-in"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000-0000"
          maxLength={8}
          value={formatCode(code)}
          onChange={(e) => setCode(digitsOnly(e.target.value).slice(0, 7))}
          aria-invalid={error ? true : undefined}
          aria-describedby="v-code-help"
        />
        <div id="v-code-help">
          {error ? (
            <Notice kind="danger" icon="alert">
              {error}
            </Notice>
          ) : (
            <p className="small p">会場のポスターにある7桁をご入力ください。QRコードを読み取った方は入力不要です。</p>
          )}
        </div>
        <button className="btn" type="submit" style={{ marginTop: 16 }}>
          入場する
          <Icon name="chev" />
        </button>
        {onBack && (
          <button className="quiet" type="button" style={{ marginTop: 8 }} onClick={onBack}>
            入場せずに前の画面へ戻る
          </button>
        )}
      </form>
    </main>
  );
}
