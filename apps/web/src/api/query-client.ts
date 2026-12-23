import { QueryClient } from '@tanstack/react-query';

/** Answers that a second request would not change. */
const PERMANENT = new Set(['unauthenticated', 'not_found', 'invalid_request']);

function isPermanent(error: Error): boolean {
  // Reads the code without importing the API client, which the landing page does not load.
  return 'code' in error && typeof error.code === 'string' && PERMANENT.has(error.code);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 2_000, retry: (failures, error) => failures < 2 && !isPermanent(error) },
    },
  });
}
