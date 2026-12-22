// 来場者・スタッフで共通の小さな部品（docs/design/mockup.html と同じ見た目）
import { useId, type ReactNode } from 'react';
import { BOARD_STATUS_LABELS, type BoardSlot, type BoardStatus } from '@nt/shared';
import { LOGOTYPE, LOGOTYPE_DIGITS } from './fudamaru-logotype';

const ICONS = {
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  phone: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  undo: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  vol: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  chev: '<path d="m9 18 6-6-6-6"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-4M12 16V8M17 16v-7"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}

export function Chip({ kind, icon, children }: { kind: string; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`st st-${kind}`}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

const STATUS_ICON: Partial<Record<BoardStatus, IconName>> = { available: 'check', paused: 'pause' };

/** 枠の状態（V-02）。色だけでなく文言でも示す */
export function StatusChip({ slot }: { slot: Pick<BoardSlot, 'status'> & { lastCall?: boolean } }) {
  return (
    <Chip kind={slot.status} icon={STATUS_ICON[slot.status]}>
      {slot.lastCall ? '受付終了' : BOARD_STATUS_LABELS[slot.status]}
    </Chip>
  );
}

export function Notice({ kind, icon, children, onClose }: { kind: 'info' | 'warn' | 'danger' | 'ok'; icon: IconName; children: ReactNode; onClose?: () => void }) {
  return (
    <div className={`notice n-${kind}`} role={kind === 'danger' ? 'alert' : 'status'}>
      <Icon name={icon} />
      <span>{children}</span>
      {onClose && (
        <button className="x" onClick={onClose} aria-label="お知らせを閉じる">
          <Icon name="x" size={16} />
        </button>
      )}
    </div>
  );
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button className="sw" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

export function Loading({ text = '読み込んでいます' }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <FudamaruMark size={48} className="fudamaru-wait" />
      <span className="hl">{text}</span>
      <span className="small">そのまま少しお待ちください。</span>
    </div>
  );
}

/** 相談員の頭文字アイコン */
export function Avatar({ name, off }: { name: string; off?: boolean }) {
  return (
    <span className={`win${off ? ' off' : ''}`} aria-hidden="true">
      {name.charAt(0)}
    </span>
  );
}

/** 明治学院大学の公式ロゴ（public/brand の SVG。形・色は変えない）。紙と黄色の上は墨版、ink などの濃い面の上は白抜き */
export type LogoVariant = 'symbol' | 'ring' | 'lockup-3line' | 'lockup-2line';
export function Logo({ variant = 'symbol', tone = 'ink', height = 24, className }: { variant?: LogoVariant; tone?: 'ink' | 'white'; height?: number; className?: string }) {
  const alt = variant === 'symbol' ? '明治学院大学' : '明治学院大学 Meiji Gakuin University';
  return <img className={className ? `logo-img ${className}` : 'logo-img'} src={`${import.meta.env.BASE_URL}brand/mg-${variant}${tone === 'white' ? '-white' : ''}.svg`} alt={alt} height={height} style={{ height, width: 'auto', flex: 'none' }} />;
}

/**
 * このシステムの名前「ふだまる」のシンボル（番号札にアーチと光の窓）。public/fudamaru の SVG と同じ形。
 * size は高さ（幅はその 36/51）。本体は currentColor（墨。濃い面の上では白）、穴の光は季節の光（--p-light）。高さ 32px 未満は2本の線を外した小サイズ形にする。
 * 大学のロゴとは重ねず、離して置く。
 */
export function FudamaruMark({ size = 24, className }: { size?: number; className?: string }) {
  const small = size < 32;
  const r = small ? 6 : 7;
  const d =
    `M14 60V27A18 18 0 0 1 50 27V60ZM${32 + r} 24A${r} ${r} 0 1 0 ${32 - r} 24A${r} ${r} 0 1 0 ${32 + r} 24Z` +
    (small ? '' : 'M22 38h20v4.5H22ZM22 47h13v4.5H22Z');
  return (
    <svg className={className ? `fudamaru-mark ${className}` : 'fudamaru-mark'} width={Math.round((size * 36) / 51)} height={size} viewBox="14 9 36 51" aria-hidden="true" focusable="false">
      <path fill="currentColor" fillRule="evenodd" d={d} />
      <circle className="fudamaru-light" cx="32" cy="24" r={small ? 3.5 : 4} style={{ fill: 'var(--p-light)' }} />
    </svg>
  );
}

/**
 * 「ふだまる」のロゴタイプ（半券つき）。丸ゴシックの名前を札に収め、切り取り線の先の半券に番号と光の窓を置く。
 * height は高さ（幅はその約 4.4 倍）。40px 未満は枠と点を太くした小サイズ形に自動で切り替える。
 * num を渡すと半券の番号をその数字にする（整理券の画面で本当の番号を見せる）。渡さないときは基本形の「01」。
 * tone="ink" は紙の地の上（墨。半券は墨で塗り、番号と光の窓を抜く）、tone="white" は墨の地の上（半券は地の墨のまま）。
 * 光は --p-light（季節の光）で、必ず墨の上に置く。シンボル（FudamaruMark）と横に並べない。
 */
export function Logotype({ height = 28, num, tone = 'ink', className }: { height?: number; num?: number | string; tone?: 'ink' | 'white'; className?: string }) {
  const maskId = `fudamaru-lt-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const f = height < 40 ? LOGOTYPE.small : LOGOTYPE.standard;
  const text = (num === undefined ? '01' : String(num).padStart(2, '0')).replace(/[^0-9]/g, '');
  const glyphs = [...text].flatMap((c) => LOGOTYPE_DIGITS[c] ?? []);
  const raw = glyphs.reduce((w, g) => w + g.adv, 0);
  const sc = Math.min(f.num.scale, f.num.maxW / raw);
  let x = f.num.cx - (raw * sc) / 2 - 12 * sc;
  const y = f.num.cy + (711 * sc) / 2;
  const digits = glyphs.map((g, i) => {
    const el = <path key={i} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc.toFixed(4)} ${(-sc).toFixed(4)})`} d={g.d} />;
    x += g.adv * sc;
    return el;
  });
  const label = num === undefined ? 'ふだまる' : `ふだまる 整理券 No.${text}`;
  const light = <circle className="fudamaru-light" cx={f.light.cx} cy={f.light.cy} r={f.light.r} style={{ fill: 'var(--p-light)' }} />;
  return (
    <svg className={className ? `fudamaru-logotype ${className}` : 'fudamaru-logotype'} data-tone={tone} width={Math.round((height * f.w) / f.h)} height={height} viewBox={`0 0 ${f.w} ${f.h}`} role="img" aria-label={label}>
      <path fill="currentColor" d={f.base} />
      {tone === 'ink' ? (
        <>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width={f.w} height={f.h}>
            <rect width={f.w} height={f.h} fill="#fff" />
            <g fill="#000">{digits}</g>
            <circle cx={f.light.cx} cy={f.light.cy} r={f.light.r} fill="#000" />
          </mask>
          <path fill="currentColor" d={f.stub} mask={`url(#${maskId})`} />
        </>
      ) : (
        <g fill="currentColor">{digits}</g>
      )}
      {light}
    </svg>
  );
}

/** 画面の上に置く「ふだまる」。ヘッダーは md（28px）、入場ゲートは大学の二行ロゴと高さをそろえた lg（30px）。num は半券の番号 */
export function Brand({ size = 'md', num }: { size?: 'md' | 'lg'; num?: number }) {
  return <Logotype height={size === 'lg' ? 30 : 28} num={num} className="brand" />;
}

export function Header({ eyebrow, num }: { eyebrow: string; num?: number }) {
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="between">
        <Brand num={num} />
        <Logo variant="symbol" />
      </div>
      <span className="eyebrow">{eyebrow}</span>
    </div>
  );
}
