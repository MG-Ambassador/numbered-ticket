import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { browserSessionPersistence, connectAuthEmulator, getAuth, initializeAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, initializeFirestore, memoryLocalCache, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, type Functions } from 'firebase/functions';
import { REGION } from '@nt/shared';

// 本番の設定値はビルド時の環境変数（VITE_FB_*）で渡す（GitHub Actions の変数。docs/phases/p4-integration.md）。
// Emulator では demo プロジェクトを使う。
export const useEmulator = import.meta.env.DEV || import.meta.env.VITE_USE_EMULATOR === 'true';
const projectId = import.meta.env.VITE_FB_PROJECT_ID ?? 'demo-numbered-ticket';

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FB_API_KEY ?? 'demo-key',
  authDomain: import.meta.env.VITE_FB_AUTH_DOMAIN ?? `${projectId}.firebaseapp.com`,
  projectId,
  appId: import.meta.env.VITE_FB_APP_ID ?? 'demo-app',
};

/**
 * 画面の種類。種類ごとに Firebase のアプリを分け、ログイン状態（匿名ユーザーとクレーム）を別々に保存する。
 * 同じ端末で来場者とスタッフの画面を開いても、クレームが上書きされないようにするため。
 * 来場者は相談の種類でも分ける（visitor/zone.ts）。学生相談と職員相談の QR を同じ端末で読んでも、互いの入場を上書きしない
 */
export type Surface = 'visitor' | 'visitor-student' | 'visitor-office' | 'staff' | 'admin';

export interface Clients {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  functions: Functions;
}

const cache = new Map<Surface, Clients>();

export function clients(surface: Surface): Clients {
  const hit = cache.get(surface);
  if (hit) return hit;
  // 開発中のホットリロードでこのモジュールが読み直されたときは、作ってあるアプリをそのまま使う
  const existing = getApps().find((a) => a.name === surface);
  const app = existing ?? initializeApp(firebaseConfig, surface);
  // App Check は使わない（2026-12-16 決定）。強制しないまま初期化すると、reCAPTCHA の読み込みと
  // トークン交換（通信6本）で起動が遅くなるだけで、守る効果がなかった。docs/phases/p4-integration.md の 2章
  // 管理者のログインは、タブを閉じると消える（質問箱の sessionStorage と同じ）。ほかの画面は従来どおり
  const auth = surface === 'admin' && !existing ? initializeAuth(app, { persistence: browserSessionPersistence }) : getAuth(app);
  // 設計書 4章「SDK はメモリキャッシュのみ」
  const db = existing ? getFirestore(app) : initializeFirestore(app, { localCache: memoryLocalCache() });
  const functions = getFunctions(app, REGION);
  if (useEmulator && !existing) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  }
  const c = { app, auth, db, functions };
  cache.set(surface, c);
  return c;
}
