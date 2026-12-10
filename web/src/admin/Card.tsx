// 管理画面のカード（見出しの行＋本文）。見た目は admin.css の .mcard
import type { ReactNode } from 'react';

export function Card({
  title,
  aside,
  children,
  bodyless,
  sunk,
  as = 'section',
  ...rest
}: {
  title: ReactNode;
  /** 見出しの右側（補足の文字やボタン） */
  aside?: ReactNode;
  children?: ReactNode;
  /** true なら本文の余白を付けない（表を端まで並べるとき） */
  bodyless?: boolean;
  /** 地を一段沈める（補助の情報） */
  sunk?: boolean;
  as?: 'section' | 'form';
  onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  const Tag = as;
  return (
    <Tag className={`mcard${sunk ? ' sunk' : ''}${bodyless ? ' flush' : ''}`} {...(rest as object)}>
      <div className="mh" style={bodyless ? { padding: '24px 24px 0' } : undefined}>
        <h2 className="tl">{title}</h2>
        {aside && (typeof aside === 'string' ? <span className="small">{aside}</span> : aside)}
      </div>
      {bodyless ? children : <div className="stack-y">{children}</div>}
    </Tag>
  );
}
