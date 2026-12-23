// 来場者の画面の区分。相談の種類ごとに URL・ログイン・端末の記録を分け、別の相談の画面が開かないようにする。
//   /student … 学生個別相談（ブース型）、/office … 職員個別相談（単一型）
//   /        … 種類なしの既存イベントと、URL を分ける前に作ったポスターの QR（入場後に種類の URL へ移る）
import { VISITOR_PATHS, type EventKind } from '@nt/shared';
import type { Surface } from '../firebase';

export interface Zone {
  id: 'root' | EventKind;
  /** URL の先頭（root は空） */
  base: string;
  surface: Surface;
}

export const ZONES: Readonly<Record<Zone['id'], Zone>> = {
  root: { id: 'root', base: '', surface: 'visitor' },
  booth: { id: 'booth', base: VISITOR_PATHS.booth, surface: 'visitor-student' },
  single: { id: 'single', base: VISITOR_PATHS.single, surface: 'visitor-office' },
};

export function zoneOfPath(path: string): Zone {
  return [ZONES.booth, ZONES.single].find((z) => path === z.base || path.startsWith(`${z.base}/`)) ?? ZONES.root;
}

// ---- 端末の記録（localStorage）。root は URL を分ける前のキーのまま ----------------

type Key = 'lastTicket' | 'lastSlot' | 'active';
const keyOf = (z: Zone, k: Key) => (z.id === 'root' ? `nt.visitor.${k}` : `nt.visitor${z.base.replace('/', '.')}.${k}`);

export function readZone(z: Zone, k: Key): string | null {
  try {
    return localStorage.getItem(keyOf(z, k));
  } catch {
    return null;
  }
}
export function writeZone(z: Zone, k: Key, v: string | null): void {
  try {
    if (v) localStorage.setItem(keyOf(z, k), v);
    else localStorage.removeItem(keyOf(z, k));
  } catch {
    /* プライベートブラウズなど */
  }
}

/** もう一方の相談で持っている整理券への案内。閉場時刻を過ぎた記録は出さない */
export function otherTicket(z: Zone): { href: string; label: string } | null {
  if (z.id === 'root') return null;
  const other = z.id === 'booth' ? ZONES.single : ZONES.booth;
  const until = Number(readZone(other, 'active'));
  if (!until || until < Date.now()) return null;
  return { href: `${other.base}/ticket`, label: other.id === 'booth' ? '学生相談' : '職員相談' };
}
