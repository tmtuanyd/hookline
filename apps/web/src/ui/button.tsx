import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './button.module.css';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `primary` causes a send or a retry; there is at most one in view. */
  look?: 'primary' | 'plain' | 'quiet' | 'danger';
  isBusy?: boolean;
};

export function Button({
  look = 'plain',
  isBusy = false,
  className,
  disabled,
  ...props
}: ButtonProps): ReactNode {
  return (
    <button
      type="button"
      {...props}
      className={[styles.button, styles[look], className].filter(Boolean).join(' ')}
      // Stays focusable while busy, so keyboard users do not lose their place.
      aria-disabled={isBusy || undefined}
      disabled={disabled}
      onClick={isBusy ? undefined : props.onClick}
      data-busy={isBusy || undefined}
    />
  );
}
