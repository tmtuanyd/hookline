import type { BulkReplay, Delivery, DeliveryDetail, DeliveryPage } from '@hookline/core';
import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type UseMutationResult,
} from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { queries, updateCachedDeliveries } from '../api/queries.ts';
import { plural } from '../ui/format.ts';
import { useToast } from '../ui/toast.tsx';

/**
 * Sends deliveries again. The lists change at once; if the server refuses,
 * they go back to exactly what they were.
 */
export function useReplay(): UseMutationResult<{ replayed: number }, Error, BulkReplay> {
  const client = useQueryClient();
  const toast = useToast();

  return useMutation({
    mutationFn: (target) => {
      const only = 'ids' in target && target.ids.length === 1 ? target.ids[0] : undefined;
      return only === undefined ? api.replayMany(target) : api.replay(only);
    },
    onMutate: async (target) => {
      await client.cancelQueries({ queryKey: ['deliveries'] });
      const lists = client.getQueriesData<InfiniteData<DeliveryPage>>({ queryKey: ['deliveries'] });
      const isTarget = (delivery: Pick<Delivery, 'id' | 'endpointId' | 'status'>): boolean =>
        'ids' in target
          ? target.ids.includes(delivery.id)
          : delivery.status === 'dead' &&
            (target.endpointId === undefined || target.endpointId === delivery.endpointId);
      const toWaiting = {
        status: 'pending',
        deadReason: null,
        finishedAt: null,
        nextAttemptAt: new Date().toISOString(),
      } as const;

      updateCachedDeliveries(client, (delivery) =>
        isTarget(delivery) ? { ...delivery, ...toWaiting } : delivery,
      );
      const details = client.getQueriesData<DeliveryDetail>({ queryKey: ['delivery'] });
      client.setQueriesData<DeliveryDetail>({ queryKey: ['delivery'] }, (detail) =>
        detail !== undefined && isTarget(detail) ? { ...detail, ...toWaiting } : detail,
      );
      return [...lists, ...details];
    },
    onError: (error, _, snapshots) => {
      for (const [key, data] of snapshots ?? []) client.setQueryData(key, data);
      toast('failed', error.message);
    },
    onSuccess: ({ replayed }) => {
      if (replayed === 0) toast('failed', 'Nothing to replay. These deliveries are no longer dead');
      else toast('done', `${plural(replayed, 'delivery', 'deliveries')} back in the queue`);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queries.workspace.queryKey });
      void client.invalidateQueries({ queryKey: queries.endpoints.queryKey });
    },
  });
}
