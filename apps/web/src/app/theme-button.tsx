import { useState, type ReactNode } from 'react';
import { Button } from '../ui/button.tsx';

type Theme = 'light' | 'dark';

function currentTheme(): Theme {
  const chosen = document.documentElement.dataset['theme'];
  if (chosen === 'light' || chosen === 'dark') return chosen;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeButton(): ReactNode {
  const [theme, setTheme] = useState(currentTheme);
  const other: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <Button
      look="quiet"
      aria-label={`Use the ${other} theme`}
      onClick={() => {
        document.documentElement.dataset['theme'] = other;
        setTheme(other);
        try {
          localStorage.setItem('hookline-theme', other);
        } catch {
          // Storage is blocked. The choice holds until the page closes.
        }
      }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.250" fill="none" stroke="currentColor" strokeWidth="1.500" />
        <path d="M8 1.750a6.250 6.250 0 0 1 0 12.500z" fill="currentColor" />
      </svg>
    </Button>
  );
}
