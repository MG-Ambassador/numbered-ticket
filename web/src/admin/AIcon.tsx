// 管理画面のアイコンと状態の印（試作と同じ線の太さ 2・24px）。色だけでなくアイコン＋文字で状態を示す
import type { ReactNode } from 'react';

const PATHS = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  ppl: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  back: '<path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4"/>',
  moon: '<path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/>',
  alert: '<path d="M12 3l10 18H2zM12 10v4M12 17h.01"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chart: '<path d="M3 3v18h18M7 16v-4M12 16V8M17 16v-7"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  inbox: '<path d="M3 13h5l1 3h6l1-3h5M5 5h14l2 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  stop: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  left: '<path d="M15 18l-6-6 6-6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
} as const;
export type AIconName = keyof typeof PATHS;

export function AIcon({ name }: { name: AIconName }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PATHS[name] }} />;
}

export type BadgeKind = 'calling' | 'talk' | 'idle' | 'none' | 'hold' | 'ok';
const BADGES: Record<BadgeKind, [cls: string, icon: AIconName, text: string]> = {
  calling: ['call', 'bell', '呼出中'],
  talk: ['talk', 'chat', '対応中'],
  idle: ['idle', 'moon', '空き'],
  none: ['none', 'alert', '未ログイン'],
  hold: ['hold', 'pause', '保留'],
  ok: ['ok', 'check', '受付中'],
};

/** 状態の印（アイコン＋文字）。text を渡すと文言だけ差し替える */
export function Badge({ kind, text, icon }: { kind: BadgeKind; text?: string; icon?: AIconName }) {
  const [cls, ic, label] = BADGES[kind];
  return (
    <span className={`st st-${cls}`}>
      <AIcon name={icon ?? ic} />
      {text ?? label}
    </span>
  );
}

/** 補足のある色付きの印（注意・停止など。アイコン＋文字） */
export function Pill({ kind, icon, children }: { kind: 'ok' | 'hold' | 'none' | 'idle' | 'talk'; icon: AIconName; children: ReactNode }) {
  return (
    <span className={`st st-${kind}`}>
      <AIcon name={icon} />
      {children}
    </span>
  );
}
