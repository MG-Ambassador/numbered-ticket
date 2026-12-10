// 操作の結果を知らせるスナックバー（浮いた要素。5秒で消える）。「元に戻す」は実際のサーバー操作では取り消せないので出さない
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

const SnackContext = createContext<(text: string) => void>(() => {});

export const useSnack = () => useContext(SnackContext);

export function SnackProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const snack = useCallback((t: string) => {
    setText(t);
    setOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOn(false), 5000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <SnackContext.Provider value={snack}>
      {children}
      <div className={`snack${on ? ' on' : ''}`} role="status" aria-live="polite">
        <span className="ll">{text}</span>
      </div>
    </SnackContext.Provider>
  );
}
