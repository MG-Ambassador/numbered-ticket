// 絞り込み・切り替えのチップ（選ぶと角丸が 8 → 16、チェックの印が付く）。見た目は admin.css の .fchip
import type { ReactNode } from 'react';
import { AIcon } from './AIcon';

export interface ChipItem<T extends string> {
  id: T;
  label: ReactNode;
  /** 件数（あれば右に小さく出す） */
  count?: number | string;
}

export function Chips<T extends string>({ label, items, value, onChange }: { label: string; items: ChipItem<T>[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="fchips" role="group" aria-label={label}>
      {items.map((c) => (
        <button key={c.id} type="button" className="fchip" aria-pressed={value === c.id} onClick={() => onChange(c.id)}>
          {value === c.id && <AIcon name="check" />}
          {c.label}
          {c.count !== undefined && <span className="n">{c.count}</span>}
        </button>
      ))}
    </div>
  );
}
