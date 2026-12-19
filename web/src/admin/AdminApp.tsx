// 管理者の画面（A-01 運営ID＋パスワードのログイン・初回のパスワード変更）。ログイン後は Console.tsx
// 明学の質問箱と同じ方式: 運営ID＋パスワード → 関数がカスタムトークンを返し、Firebase にログインする。
// 仮パスワードのままの間は、パスワード変更の画面だけを出す。ログインは8時間（延長なし）・タブを閉じると消える
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { signInWithCustomToken, signOut } from 'firebase/auth';
import { FUNCTION_NAMES, passwordValid, PASSWORD_MIN_LENGTH, type AdminRequest, type OperatorIdentity, type OperatorLoginRequest, type OperatorLoginResponse } from '@nt/shared';
import { clients } from '../firebase';
import { ApiError, call, errorMessage } from '../lib/api';
import { loadShirokaneFont } from '../lib/fonts';
import { useAuthState } from '../lib/hooks';
import { Loading, Logo, Logotype, Notice } from '../ui';
import './admin.css';
import { Console } from './Console';
import { RELOGIN_KEY } from './OperatorManager';
import LoginGate, { seasonOf, type LoginCredentials, type LoginResult } from '../login-gate/LoginGate';
import '../login-gate/login-gate.css';
import { fetchIdentity, productionSession } from './session';

loadShirokaneFont();

const c = clients('admin');
/** A-01: 30分無操作でログアウト */
const IDLE_MS = 30 * 60_000;

export function AdminApp() {
  const auth = useAuthState(c.auth);
  const user = auth.user;
  const isAdmin = auth.claims.admin === true;
  const [identity, setIdentity] = useState<OperatorIdentity | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // operatorLogin 直後の 1 回だけ identity を引き継ぐ（再読み込み時などは me を取り直す）
  const justLoggedInRef = useRef<OperatorIdentity | null>(null);

  useIdleLogout(!!user);
  useSessionWatch(!!user && isAdmin);

  // ログインしたら、自分の情報（ロール・仮パスワードのままか）を取る。ログイン状態が変わるたびに取り直す
  useEffect(() => {
    setProblem(null);
    if (!user || !isAdmin) {
      justLoggedInRef.current = null;
      setIdentity(null);
      return;
    }
    const fresh = justLoggedInRef.current;
    justLoggedInRef.current = null;
    if (fresh && fresh.loginId === auth.claims.opId) {
      setIdentity(fresh);
      return;
    }
    setIdentity(null);
    let alive = true;
    fetchIdentity().then(
      (me) => alive && setIdentity(me),
      (e) => {
        if (!alive) return;
        // 期限切れ・停止・再発行されたログインは、ログイン画面に戻す
        if (e instanceof ApiError && (e.reason === 'sessionExpired' || e.reason === 'forbidden')) void signOut(c.auth);
        else setProblem(errorMessage(e));
      },
    );
    return () => {
      alive = false;
    };
  }, [user?.uid, isAdmin, auth.claims.opv]); // eslint-disable-line react-hooks/exhaustive-deps

  const session = useMemo(() => (user && isAdmin && identity && !identity.mustChange ? productionSession(user, identity, setIdentity) : null), [user, isAdmin, identity]);

  if (!auth.ready) return <Loading />;
  if (!user) return <Login onLoggedIn={(me) => { justLoggedInRef.current = me; }} />;
  if (!isAdmin) {
    // 管理者以外のログイン（ありえないが、残っていたら外す）
    return (
      <Shell title="ログインできません">
        <Notice kind="danger" icon="alert">
          このアカウントは管理者ではありません。
        </Notice>
        <button className="btn2" onClick={() => void signOut(c.auth)}>
          ログアウト
        </button>
      </Shell>
    );
  }
  if (problem) {
    return (
      <Shell title="読み込めませんでした">
        <Notice kind="danger" icon="alert">
          {problem}
        </Notice>
        <button className="btn2" onClick={() => void signOut(c.auth)}>
          ログアウト
        </button>
      </Shell>
    );
  }
  if (!identity) return <Loading />;
  if (identity.mustChange) return <ChangePassword identity={identity} onChanged={setIdentity} />;
  if (!session) return <Loading />;
  return <Console session={session} onSignOut={() => void signOut(c.auth)} />;
}

function Shell({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <main className="adm sk solo" data-season={seasonOf()}>
      <Logo variant="lockup-3line" height={64} className="solo-logo" />
      <section className="solo-card" aria-labelledby="solo-h">
        <div className="solo-head">
          <Logotype height={40} className="solo-brand" />
          <span className="eyebrow">ADMIN · 運営管理</span>
          <h1 className="hs" id="solo-h">
            {title}
          </h1>
          {lead && <p className="bm soft p">{lead}</p>}
        </div>
        {children}
        <div className="solo-foot">
          <a href="/">← 来場者用の画面へ戻る</a>
        </div>
      </section>
    </main>
  );
}

/** 無効になったログインを確かめる間隔。停止・再発行・ロール変更・ID 変更の「すぐに無効」を、画面を開いたままでも1分以内に効かせる */
const SESSION_WATCH_MS = 60_000;

/**
 * ログイン中の画面を開いたままでも、停止・再発行・ロール変更・ID 変更で無効になったら、ログイン画面に戻す。
 * 操作（callable）のときだけ確かめると、何も押さない画面は、無効になったあともライブの表示を見続けられる。
 * 自分の情報の取得（me）は1件の読み取りだけ。タブに戻ったときにも確かめる
 */
function useSessionWatch(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const check = () => {
      fetchIdentity().catch((e) => {
        if (e instanceof ApiError && (e.reason === 'sessionExpired' || e.reason === 'forbidden')) void signOut(c.auth);
      });
    };
    const timer = setInterval(check, SESSION_WATCH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active]);
}

function useIdleLogout(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(() => void signOut(c.auth), IDLE_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void signOut(c.auth), IDLE_MS);
    };
    const events = ['pointerdown', 'keydown', 'scroll'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [active]);
}

// ---- ログイン（運営ID・パスワード） ------------------------------------------------

function Login({ onLoggedIn }: { onLoggedIn: (identity: OperatorIdentity | null) => void }) {
  // 見た目と文言は mga_dev 共通ログイン「白金の窓」（shared/login-gate）。ここではサーバーの結果を渡すだけ
  // 自分の ID を変えた直後なら、新しい ID を入れておき、案内を出す
  const [renamed] = useState(() => {
    const id = sessionStorage.getItem(RELOGIN_KEY);
    if (id) sessionStorage.removeItem(RELOGIN_KEY);
    return id;
  });

  async function submit({ loginId, password }: LoginCredentials): Promise<LoginResult> {
    try {
      const res = await call<OperatorLoginRequest, OperatorLoginResponse>(c.functions, FUNCTION_NAMES.operatorLogin, { loginId: loginId.trim(), password });
      // signInWithCustomToken の最中に onIdTokenChanged が走るため、先に引き継ぎ用の identity を渡す
      onLoggedIn(res.identity);
      try {
        await signInWithCustomToken(c.auth, res.token);
      } catch (e) {
        onLoggedIn(null);
        throw e;
      }
      return { ok: true };
    } catch (err) {
      const e2 = err instanceof ApiError ? err : null;
      if (e2?.reason === 'invalidCredentials') return { ok: false, reason: 'mismatch' };
      if (e2?.reason === 'rateLimited') return { ok: false, reason: 'locked', retryAfterSeconds: e2.details?.retryAfterSeconds };
      return { ok: false, reason: 'message', message: errorMessage(err) };
    }
  }

  return (
    <LoginGate
      service="ふだまる"
      serviceEn="FUDAMARU"
      eyebrow="ADMIN · 運営管理"
      brand={<Logotype height={72} className="mglg-brand" />}
      audience="運営者専用"
      description="運営IDとパスワードでログインして、当日のブース運営や記録の確認を行います。アカウントは運営責任者が発行します。"
      help="ログインは8時間で切れます。"
      back={{ href: '/', label: '来場者用の画面へ戻る' }}
      initialLoginId={renamed ?? ''}
      notice={renamed ? 'ID を変更しました。新しい ID で再度ログインしてください' : undefined}
      onSubmit={submit}
    />
  );
}

// ---- 初回のパスワード変更（仮パスワードのまま） ------------------------------------------

function ChangePassword({ identity, onChanged }: { identity: OperatorIdentity; onChanged: (me: OperatorIdentity) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== confirm) return setError('確認のパスワードが一致しません。');
    setBusy(true);
    setError(null);
    try {
      const req: AdminRequest = { op: 'changePassword', currentPassword: current, newPassword: next };
      const res = await call<AdminRequest, OperatorLoginResponse>(c.functions, FUNCTION_NAMES.admin, req);
      // 変更で古いログインは無効になる。新しいトークンで入り直す
      await signInWithCustomToken(c.auth, res.token);
      onChanged(res.identity);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Shell title="パスワードの変更">
      <p className="small p">
        {identity.displayName}さん（運営ID: {identity.loginId}）、はじめてのログインです。仮パスワードから、ご自身のパスワードに変えてください。変えるまで、ほかの操作はできません。
      </p>
      {error && (
        <Notice kind="danger" icon="alert">
          {error}
        </Notice>
      )}
      <form className="list" onSubmit={(e) => void submit(e)}>
        <div className="field">
          <label className="label" htmlFor="c-cur">
            いまのパスワード（仮パスワード）
          </label>
          <input id="c-cur" className="in" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="c-new">
            新しいパスワード（{PASSWORD_MIN_LENGTH}文字以上）
          </label>
          <input id="c-new" className="in" type="password" autoComplete="new-password" maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="c-new2">
            もう一度
          </label>
          <input id="c-new2" className="in" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        <button className="btn" type="submit" disabled={busy || !current || !passwordValid(next)}>
          パスワードを変える
        </button>
      </form>
      <button className="btn2" onClick={() => void signOut(c.auth)}>
        ログアウト
      </button>
    </Shell>
  );
}
