import type { Endpoint, UpdateEndpoint } from '@hookline/core';
import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { useToast } from '../ui/toast.tsx';

type Change = { id: string; change: UpdateEndpoint };

/** Shows a change at once and takes it back if the server refuses it. */
export function useUpdateEndpoint(): UseMutationResult<Endpoint, Error, Change> {
  const client = useQueryClient();
  const toast = useToast();
  const { queryKey } = queries.endpoints;

  const patch = (id: string, next: (endpoint: Endpoint) => Endpoint): void => {
    client.setQueryData(queryKey, (endpoints) =>
      endpoints?.map((endpoint) => (endpoint.id === id ? next(endpoint) : endpoint)),
    );
  };

  return useMutation({
    mutationKey: ['update-endpoint'],
    mutationFn: ({ id, change }) => api.updateEndpoint(id, change),
    onMutate: async ({ id, change }) => {
      // A refetch that is already on its way would bring back the old value.
      await client.cancelQueries({ queryKey });
      const previous = client.getQueryData(queryKey)?.find((endpoint) => endpoint.id === id);
      patch(id, (endpoint) => ({
        ...endpoint,
        name: change.name ?? endpoint.name,
        enabled: change.enabled ?? endpoint.enabled,
        receiver: change.receiver ?? endpoint.receiver,
        eventTypes: change.eventTypes ?? endpoint.eventTypes,
      }));
      return previous;
    },
    onSuccess: (saved, { id }) => patch(id, () => saved),
    onError: (error, { id }, previous) => {
      if (previous !== undefined) patch(id, () => previous);
      toast('failed', error.message);
    },
  });
}
