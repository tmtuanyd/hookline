import type { ReactNode } from 'react';
import styles from './state-message.module.css';

/** Empty and error states: what is the case, and what to do about it. */
export function StateMessage({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}): ReactNode {
  return (
    <div className={styles.message}>
      <h2>{title}</h2>
      {children !== undefined && <p>{children}</p>}
      {action}
    </div>
  );
}
