import type { ReactNode } from 'react';
import form from '../ui/form.module.css';

/** The types the simulated traffic uses. Any other type can still be sent to endpoints that take all events. */
const KNOWN_TYPES = [
  'order.created',
  'order.shipped',
  'invoice.paid',
  'invoice.payment_failed',
  'subscription.updated',
];

export function EventTypeChecks({
  selected,
  onChange,
}: {
  selected: readonly string[];
  onChange: (types: string[]) => void;
}): ReactNode {
  const types = [...new Set([...KNOWN_TYPES, ...selected])];
  return (
    <fieldset className={form.checks}>
      <legend className={form.label}>Events, none selected means all</legend>
      {types.map((type) => (
        <label key={type} className={form.check}>
          <input
            type="checkbox"
            checked={selected.includes(type)}
            onChange={(event) =>
              onChange(
                event.target.checked ? [...selected, type] : selected.filter((other) => other !== type),
              )
            }
          />
          {type}
        </label>
      ))}
    </fieldset>
  );
}
