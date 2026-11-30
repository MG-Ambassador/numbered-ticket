// 管理画面のカード（見出しの行＋本文）。見た目は admin.css の .adm-card
import type { ReactNode } from 'react';

export function Card({
  title,
  aside,
  hero,
  children,
  bodyless,
  as = 'section',
  ...rest
}: {
  title: ReactNode;
  /** 見出しの右側（補足の文字やボタン） */
  aside?: ReactNode;
  hero?: boolean;
  children?: ReactNode;
  /** true なら本文の余白を付けない（表や区切りの行を端まで並べるとき） */
  bodyless?: boolean;
  as?: 'section' | 'form';
  onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  const Tag = as;
  return (
    <Tag className={`adm-card${hero ? ' hero' : ''}`} {...(rest as object)}>
      <div className="adm-card-head">
        <h2>{title}</h2>
        {aside && (typeof aside === 'string' ? <span className="small">{aside}</span> : aside)}
      </div>
      {bodyless ? children : <div className="adm-body">{children}</div>}
    </Tag>
  );
}
