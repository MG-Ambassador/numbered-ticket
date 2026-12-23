import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { usePath } from './lib/hooks';
import { Loading } from './ui';
import { VisitorApp } from './visitor/VisitorApp';
import { zoneOfPath } from './visitor/zone';
import './styles.css';

// スタッフ・管理者の画面は別のファイルに分け、来場者が開いたときには読み込まない（P4: 来場者の読み込みを軽くする）
const StaffApp = lazy(() => import('./staff/StaffApp').then((m) => ({ default: m.StaffApp })));
const AdminApp = lazy(() => import('./admin/AdminApp').then((m) => ({ default: m.AdminApp })));
const AuthAction = lazy(() => import('./auth/AuthAction').then((m) => ({ default: m.AuthAction })));

// 設計書 5.2 の画面一覧: /student ・ /office（と種類なしのイベントの /）以下の /slots ・ /ticket は来場者、/staff はスタッフ、/admin は管理者
// /auth-action は Firebase Authentication のメールのリンク先（auth/AuthAction.tsx）
function App() {
  const path = usePath();
  if (path.startsWith('/auth-action')) {
    return (
      <Suspense fallback={<Loading />}>
        <AuthAction />
      </Suspense>
    );
  }
  if (path.startsWith('/staff') || path.startsWith('/admin')) {
    return <Suspense fallback={<Loading />}>{path.startsWith('/staff') ? <StaffApp /> : <AdminApp />}</Suspense>;
  }
  const zone = zoneOfPath(path);
  return <VisitorApp key={zone.id} zone={zone} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
