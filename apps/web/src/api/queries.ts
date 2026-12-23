import type { Delivery, DeliveryFilter, DeliveryPage, OverviewWindow } from '@hookline/core';
import {
  infiniteQueryOptions,
  queryOptions,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from './client.ts';

/** All server state of the dashboard. Live messages update these caches; nothing copies them into component state. */
export const queries = {
  workspace: queryOptions({
    queryKey: ['workspace'],
    queryFn: ({ signal }) => api.workspace(signal),
    refetchInterval: 5_000,
  }),
  endpoints: queryOptions({
    queryKey: ['endpoints'],
    queryFn: ({ signal }) => api.endpoints(signal),
    refetchInterval: 15_000,
  }),
  endpointSecrets: (id: string) =>
    queryOptions({
      queryKey: ['endpoint-secrets', id],
      queryFn: ({ signal }) => api.endpointSecrets(id, signal),
      gcTime: 0,
    }),
  overview: (window: OverviewWindow) =>
    queryOptions({
      queryKey: ['overview', window],
      queryFn: ({ signal }) => api.overview(window, signal),
      refetchInterval: 5_000,
      placeholderData: (previous) => previous,
    }),
  deliveries: (filter: DeliveryFilter) =>
    infiniteQueryOptions({
      queryKey: ['deliveries', filter],
      queryFn: ({ pageParam, signal }) => api.deliveries(filter, pageParam, signal),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
    }),
  delivery: (id: string) =>
    queryOptions({ queryKey: ['delivery', id], queryFn: ({ signal }) => api.delivery(id, signal) }),
  apiKeys: queryOptions({ queryKey: ['api-keys'], queryFn: ({ signal }) => api.apiKeys(signal) }),
};

/** Changes deliveries in every cached list in place. Rows keep their position, so nothing jumps. */
export function updateCachedDeliveries(client: QueryClient, change: (delivery: Delivery) => Delivery): void {
  client.setQueriesData<InfiniteData<DeliveryPage>>({ queryKey: ['deliveries'] }, (data) => {
    if (data === undefined) return data;
    const pages = data.pages.map((page) => {
      const deliveries = page.deliveries.map(change);
      // The same objects again mean no work for React.
      return deliveries.every((delivery, index) => delivery === page.deliveries[index])
        ? page
        : { ...page, deliveries };
    });
    return pages.every((page, index) => page === data.pages[index]) ? data : { ...data, pages };
  });
}
