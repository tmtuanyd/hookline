import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './toast.module.css';

type Toast = { id: number; tone: 'done' | 'failed'; text: string };
type ShowToast = (tone: Toast['tone'], text: string) => void;

const ToastContext = createContext<ShowToast | null>(null);
const VISIBLE_MS = 5_000;
let lastId = 0;

export function ToastProvider({ children }: { children: ReactNode }): ReactNode {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback<ShowToast>((tone, text) => {
    const id = (lastId += 1);
    setToasts((current) => [...current.slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), VISIBLE_MS);
  }, []);

  const regionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Showing the popover again puts it above a dialog that opened in the meantime.
    regionRef.current?.hidePopover();
    if (toasts.length > 0) regionRef.current?.showPopover();
  }, [toasts]);

  return (
    <ToastContext value={show}>
      {children}
      <div ref={regionRef} popover="manual" className={styles.region} role="status" aria-live="polite">
        {toasts.map((toast) => (
          <p key={toast.id} className={styles.toast} data-tone={toast.tone}>
            {toast.text}
          </p>
        ))}
      </div>
    </ToastContext>
  );
}

export function useToast(): ShowToast {
  const show = use(ToastContext);
  if (show === null) throw new Error('useToast needs a ToastProvider');
  return show;
}
