'use client';

/**
 * mga_dev 共通ログイン「白金の窓」 — Shirokane デザインシステム
 *
 * 明治学院大学の mga_dev サービスで共通に使うログイン画面。
 * React だけに依存する（ほかのライブラリは不要）。見た目は login-gate.css。
 * 使い方は同じフォルダの README.md を参照。
 */

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface LoginCredentials {
  loginId: string;
  password: string;
}

/** onSubmit が返す結果。例外は投げずに、この形で返す。 */
export type LoginResult =
  | { ok: true }
  /** ID かパスワードが違う。remaining は「あと何回まちがえるとロックされるか」（分かるときだけ） */
  | { ok: false; reason: 'mismatch'; remaining?: number; lockMinutes?: number }
  /** 試行が多すぎて一時的に止めている */
  | { ok: false; reason: 'locked'; retryAfterSeconds?: number }
  /** そのほか（通信できない等）。message はそのまま画面に出るので、専門用語を入れない */
  | { ok: false; reason: 'message'; message: string };

export interface LoginGateProps {
  /** サービス名（見出し）。例：明学の質問箱 */
  service: string;
  /** サービスの英文名（大文字の小見出し）。例：MEIGAKU QUESTION BOX */
  serviceEn: string;
  /** 小見出しの後ろの役割。既定 ADMIN */
  roleEn?: string;
  /** 小見出しを丸ごと差し替える（例：ADMIN · 運営管理）。無ければ「serviceEn · roleEn」 */
  eyebrow?: string;
  /** 見出しに置くロゴタイプ。渡すと文字のサービス名の代わりに出す（読み上げはロゴ側の名前） */
  brand?: ReactNode;
  /** 右上の札。既定「運営者専用」 */
  audience?: string;
  /** 見出しの下の説明 */
  description?: string;
  /** ID 欄のラベル。既定「運営ID」 */
  idLabel?: string;
  /** パスワード欄の下の補足 */
  help?: string;
  /** 戻り先（来場者の画面など）。無ければ出さない */
  back?: { href: string; label: string };
  /** 季節。既定 'auto'（3–5春・6–8夏・9–11秋・12–2冬） */
  season?: Season | 'auto';
  /** ロゴと線画を置いたフォルダ。既定 '/shirokane/'（public/shirokane/ に assets を置く） */
  assetBase?: string;
  /** 画面の上に出す案内（「ログインの有効期限が切れました」など） */
  notice?: ReactNode;
  /** 一時ロック中として最初から開く（サーバーが 429 を返し続けている等） */
  initiallyLocked?: boolean;
  /** 運営IDの欄に最初から入れておく値（ID を変えた直後など） */
  initialLoginId?: string;
  /** ログインの処理。結果を LoginResult で返す */
  onSubmit: (credentials: LoginCredentials) => Promise<LoginResult>;
  /** ログインできたあと、光が窓に満ちてから呼ばれる（約0.9秒後） */
  onSuccess?: () => void;
}

type Phase = 'idle' | 'empty' | 'busy' | 'done' | 'mismatch' | 'locked' | 'message';

const SEASON_LABEL: Record<Season, string> = {
  spring: 'SPRING · 菜の花',
  summer: 'SUMMER · 陽光',
  autumn: 'AUTUMN · 銀杏',
  winter: 'WINTER · 陽だまり',
};

export function seasonOf(date = new Date()): Season {
  const m = date.getMonth() + 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 11) return 'autumn';
  return 'winter';
}

const DONE_DELAY_MS = 900;

export default function LoginGate({
  service,
  serviceEn,
  roleEn = 'ADMIN',
  eyebrow,
  brand,
  audience = '運営者専用',
  description = '運営IDとパスワードでログインします。アカウントは運営責任者が発行します。',
  idLabel = '運営ID',
  help = '忘れたときは、運営責任者に再発行を依頼してください。',
  back,
  season = 'auto',
  assetBase = '/shirokane/',
  notice,
  initiallyLocked = false,
  initialLoginId = '',
  onSubmit,
  onSuccess,
}: LoginGateProps) {
  const uid = useId();
  const formId = `${uid}-form`;
  const idId = `${uid}-id`;
  const pwId = `${uid}-pw`;
  const errId = `${uid}-err`;
  const [loginId, setLoginId] = useState(initialLoginId);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [phase, setPhase] = useState<Phase>(initiallyLocked ? 'locked' : 'idle');
  const [detail, setDetail] = useState<{ remaining?: number; lockMinutes?: number; retryMinutes?: number; message?: string }>({});
  const pwRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 季節はクライアントの暦で決める（SSR とのずれを避けるため、初回描画後に確定）
  const [autoSeason, setAutoSeason] = useState<Season>('winter');
  useEffect(() => setAutoSeason(seasonOf()), []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const s: Season = season === 'auto' ? autoSeason : season;
  const base = assetBase.endsWith('/') ? assetBase : `${assetBase}/`;
  const locked = phase === 'locked';
  const busy = phase === 'busy';
  const done = phase === 'done';
  const invalid = phase === 'empty' || phase === 'mismatch';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (locked || busy || done) return;
    if (!loginId.trim() || !password) {
      setPhase('empty');
      return;
    }
    setPhase('busy');
    let result: LoginResult;
    try {
      result = await onSubmit({ loginId: loginId.trim(), password });
    } catch {
      result = { ok: false, reason: 'message', message: '通信できませんでした。接続を確かめて、もう一度お試しください。' };
    }
    setPassword('');
    if (result.ok) {
      setPhase('done');
      timer.current = setTimeout(() => onSuccess?.(), DONE_DELAY_MS);
      return;
    }
    if (result.reason === 'mismatch') {
      setDetail({ remaining: result.remaining, lockMinutes: result.lockMinutes });
      setPhase('mismatch');
    } else if (result.reason === 'locked') {
      setDetail({ retryMinutes: result.retryAfterSeconds ? Math.max(1, Math.ceil(result.retryAfterSeconds / 60)) : undefined });
      setPhase('locked');
    } else {
      setDetail({ message: result.message });
      setPhase('message');
    }
    requestAnimationFrame(() => pwRef.current?.focus());
  }

  const clearEmpty = () => {
    if (phase === 'empty') setPhase('idle');
  };

  const btnLabel = locked ? 'しばらくお待ちください' : busy ? '確認しています' : done ? '移動しています' : 'ログイン';

  return (
    <div className="mglg" data-season={s}>
      {/* 窓の絵（飾りなので読み上げない） */}
      <div className="mglg-art" aria-hidden="true">
        <div className={`mglg-stage${done ? ' is-open' : ''}`}>
          <svg className="mglg-arch" width="440" height="560" viewBox="0 0 440 560">
            <path pathLength={1} d="M-400 500 H840" strokeWidth="1" />
            <path pathLength={1} d="M2 500 V222 A218 218 0 0 1 438 222 V500" strokeWidth="1" />
            <path pathLength={1} d="M30 500 V236 A190 190 0 0 1 410 236 V500" strokeWidth="1" style={{ animationDelay: '160ms' }} />
            <path pathLength={1} d="M52 500 V232 A168 168 0 0 1 388 232 V500" strokeWidth="1.5" style={{ animationDelay: '320ms' }} />
            <path className="mglg-patch" d="M70 500 H370 L306 548 Q160 566 6 548 Z" />
          </svg>
          <div className="mglg-win">
            <div className="mglg-sunwrap"><div className="mglg-sun" /></div>
            {MOTES.map((m, i) => (
              <span key={i} className="mglg-mote" style={{ left: m[0], top: m[1], animationDelay: m[2] }} />
            ))}
            <img className="mglg-ill" src={`${base}season-${s}.svg`} alt="" />
          </div>
        </div>
        <p className="mglg-eyebrow mglg-caption mglg-rise" style={{ ['--mglg-delay' as string]: '1400ms' }}>{SEASON_LABEL[s]}</p>
      </div>

      <div className="mglg-panel">
        <div className="mglg-inner">
          <header className="mglg-head mglg-rise" style={{ ['--mglg-delay' as string]: '120ms' }}>
            <img className="mglg-logo" src={`${base}mg-lockup-3line.svg`} alt="明治学院大学 Meiji Gakuin University" />
            <span className="mglg-chip"><LockIcon />{audience}</span>
          </header>

          <main className="mglg-body">
            <p className="mglg-eyebrow mglg-rise" style={{ ['--mglg-delay' as string]: '260ms' }}>{eyebrow ?? `${serviceEn} · ${roleEn}`}</p>
            <h1 className={`mglg-title mglg-rise${brand ? ' mglg-title-brand' : ''}`} style={{ ['--mglg-delay' as string]: '320ms' }}>
              {brand ?? <span className="mglg-mark">{service}</span>}
            </h1>
            <p className="mglg-desc mglg-rise" style={{ ['--mglg-delay' as string]: '360ms' }}>{description}</p>

            {notice && phase === 'idle' && (
              <div className="mglg-notice mglg-notice--quiet mglg-rise" role="status"><InfoIcon /><p>{notice}</p></div>
            )}
            <div id={errId} aria-live="assertive">
              {phase === 'empty' && (
                <div className="mglg-notice mglg-notice--warning mglg-rise" role="alert"><AlertIcon /><p>{idLabel}とパスワードを入力してください。</p></div>
              )}
              {phase === 'mismatch' && (
                <div className="mglg-notice mglg-notice--warning mglg-rise" role="alert"><AlertIcon /><p>
                  <b>{idLabel}かパスワードが登録と少し異なっているようです。</b>
                  {detail.remaining !== undefined && `あと${detail.remaining}回まちがえると、${detail.lockMinutes ? `${detail.lockMinutes}分ほど` : 'しばらく'}ログインできなくなります。`}
                </p></div>
              )}
              {phase === 'locked' && (
                <div className="mglg-notice mglg-notice--quiet mglg-rise" role="alert"><ClockIcon /><p>
                  <b>安全のため、ログインを一時的に止めています。</b>
                  {detail.retryMinutes ? `約${detail.retryMinutes}分後に` : 'しばらくしてから'}もう一度お試しください。急ぐときは運営責任者にご連絡ください。
                </p></div>
              )}
              {phase === 'message' && (
                <div className="mglg-notice mglg-notice--warning mglg-rise" role="alert"><AlertIcon /><p>{detail.message}</p></div>
              )}
            </div>
            {done && (
              <div className="mglg-welcome mglg-rise" role="status" aria-live="polite">
                <p className="mglg-eyebrow" style={{ marginBottom: 4 }}>WELCOME</p>
                <p style={{ fontSize: 17, lineHeight: '26px', fontWeight: 500 }}><span className="mglg-mark" style={{ fontWeight: 500 }}>ログインしました</span></p>
                <p className="mglg-help">{service}の画面へ移動しています。</p>
              </div>
            )}

            <form id={formId} className="mglg-form" aria-label={`${service}にログイン`} onSubmit={submit} noValidate>
              <div className="mglg-field mglg-rise" style={{ ['--mglg-delay' as string]: '420ms' }}>
                <label htmlFor={idId} className="mglg-label">{idLabel}</label>
                <input
                  id={idId}
                  className="mglg-input"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={40}
                  value={loginId}
                  onChange={(e) => { setLoginId(e.target.value); clearEmpty(); }}
                  disabled={locked || busy || done}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? errId : undefined}
                />
              </div>
              <div className="mglg-field mglg-rise" style={{ ['--mglg-delay' as string]: '500ms' }}>
                <label htmlFor={pwId} className="mglg-label">パスワード</label>
                <div className="mglg-pw">
                  <input
                    ref={pwRef}
                    id={pwId}
                    className="mglg-input"
                    type={showPw ? 'text' : 'password'}
                    name="password"
                    autoComplete="current-password"
                    maxLength={128}
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); clearEmpty(); }}
                    disabled={locked || busy || done}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errId : undefined}
                  />
                  <button
                    type="button"
                    className="mglg-eye"
                    aria-label={showPw ? 'パスワードを隠す' : 'パスワードを表示する'}
                    aria-pressed={showPw}
                    onClick={() => setShowPw((v) => !v)}
                    disabled={locked || done}
                  >
                    {showPw ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {help && <p className="mglg-help">{help}</p>}
              </div>
            </form>
          </main>

          <div className="mglg-bottom">
            <div className="mglg-actions mglg-rise" style={{ ['--mglg-delay' as string]: '580ms' }}>
              {busy && <div className="mglg-busy" role="progressbar" aria-label="確認しています"><i /></div>}
              <button type="submit" form={formId} className="mglg-btn" disabled={locked || busy || done}>
                <LoginIcon />{btnLabel}
              </button>
            </div>
            {back && (
              <div className="mglg-backrow">
                <a className="mglg-back" href={back.href}><ArrowLeftIcon />{back.label}</a>
              </div>
            )}
          </div>

          <p className="mglg-foot">MEIJI GAKUIN UNIVERSITY · {service}</p>
        </div>
      </div>
    </div>
  );
}

/** 窓の中を昇る光の粒：[left, top, delay] */
const MOTES: [string, string, string][] = [
  ['22%', '70%', '1.6s'],
  ['64%', '78%', '3.1s'],
  ['42%', '62%', '4.7s'],
  ['78%', '58%', '6.2s'],
  ['32%', '84%', '7.4s'],
];

/* 線のアイコン（Lucide 相当、stroke 1.5）。currentColor を継承する */
const iconProps = { 'aria-hidden': true, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
function LockIcon() { return <svg {...iconProps} width="16" height="16"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>; }
function AlertIcon() { return <svg {...iconProps}><circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16.5v.01" /></svg>; }
function InfoIcon() { return <svg {...iconProps}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.5v.01" /></svg>; }
function ClockIcon() { return <svg {...iconProps}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>; }
function EyeIcon() { return <svg {...iconProps} width="20" height="20"><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z" /><circle cx="12" cy="12" r="3" /></svg>; }
function EyeOffIcon() { return <svg {...iconProps} width="20" height="20"><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3 3.8" /><path d="M6.6 6.6A17 17 0 0 0 2.5 12s3.5 7 9.5 7a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>; }
function LoginIcon() { return <svg {...iconProps}><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="m10 17 5-5-5-5" /><path d="M15 12H3" /></svg>; }
function ArrowLeftIcon() { return <svg {...iconProps} width="16" height="16"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>; }
