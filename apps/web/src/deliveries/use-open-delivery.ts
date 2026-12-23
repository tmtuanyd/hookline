import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/** An open delivery is part of the address, so it can be shared and Back closes it. */
export function useOpenDelivery(): (deliveryId: string) => void {
  const [, setParams] = useSearchParams();
  return useCallback(
    (deliveryId) =>
      setParams(
        (current) => {
          current.set('delivery', deliveryId);
          current.delete('attempt');
          return current;
        },
        { preventScrollReset: true },
      ),
    [setParams],
  );
}

export function useCloseDelivery(): () => void {
  const [, setParams] = useSearchParams();
  return useCallback(
    () =>
      setParams(
        (current) => {
          current.delete('delivery');
          current.delete('attempt');
          return current;
        },
        { preventScrollReset: true },
      ),
    [setParams],
  );
}
