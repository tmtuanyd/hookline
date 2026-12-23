import { useLayoutEffect, useRef, type ReactNode } from 'react';
import styles from './dialog.module.css';

/**
 * A modal on the native dialog element, which brings the focus trap, Escape and
 * the return of focus. `sheet` slides in from the side; `box` sits in the middle.
 */
export function Dialog({
  look,
  label,
  onClose,
  children,
}: {
  look: 'sheet' | 'box';
  label: string;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);

  // A layout effect, because its cleanup runs while the dialog is still in the page.
  // Only then does close() give the focus back to where it was.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={[styles.dialog, styles[look]].join(' ')}
      aria-label={label}
      onCancel={(event) => {
        // Closing is the owner's decision, usually a change of the address.
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.content}>{children}</div>
    </dialog>
  );
}
