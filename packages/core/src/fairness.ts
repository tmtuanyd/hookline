/**
 * Shares worker capacity between endpoints one slot at a time, in the order
 * given. An endpoint with a long backlog cannot take capacity that another
 * endpoint could use.
 */
export function shareCapacity(capacity: number, wanted: readonly number[]): number[] {
  const granted = wanted.map(() => 0);
  let left = capacity;
  let progressed = true;
  while (left > 0 && progressed) {
    progressed = false;
    for (const [index, want] of wanted.entries()) {
      const current = granted[index] ?? 0;
      if (left === 0 || current >= want) continue;
      granted[index] = current + 1;
      left -= 1;
      progressed = true;
    }
  }
  return granted;
}
