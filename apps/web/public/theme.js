try {
  const theme = localStorage.getItem('hookline-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Storage is blocked. The system setting applies.
}
