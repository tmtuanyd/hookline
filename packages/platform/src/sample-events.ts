/** Invented events for the demo. The shop, its customers and the amounts do not exist. */

export type SampleEvent = { type: string; data: Record<string, unknown> };
type Random = () => number;

const PLANS = ['starter', 'team', 'business'];
const COUNTRIES = ['AU', 'SG', 'DE', 'GB', 'US', 'NL'];
const CARRIERS = ['Sendle', 'DHL', 'Ninja Van'];
const DECLINES = ['card_declined', 'insufficient_funds', 'expired_card'];

const GENERATORS: readonly {
  weight: number;
  type: string;
  data: (random: Random) => Record<string, unknown>;
}[] = [
  {
    weight: 5,
    type: 'order.created',
    data: (random) => ({
      orderId: ref('ord', random),
      customerId: ref('cus', random),
      currency: 'usd',
      total: amount(random),
      items: Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
        sku: ref('sku', random),
        quantity: 1 + Math.floor(random() * 4),
      })),
    }),
  },
  {
    weight: 4,
    type: 'invoice.paid',
    data: (random) => ({
      invoiceId: ref('inv', random),
      customerId: ref('cus', random),
      currency: 'usd',
      amountPaid: amount(random),
      method: { type: 'card', last4: digits(4, random) },
    }),
  },
  {
    weight: 3,
    type: 'order.shipped',
    data: (random) => ({
      orderId: ref('ord', random),
      carrier: pick(CARRIERS, random),
      trackingNumber: digits(12, random),
      destination: { country: pick(COUNTRIES, random) },
    }),
  },
  {
    weight: 2,
    type: 'subscription.updated',
    data: (random) => ({
      subscriptionId: ref('sub', random),
      customerId: ref('cus', random),
      plan: { from: 'starter', to: pick(PLANS, random) },
      seats: 1 + Math.floor(random() * 40),
    }),
  },
  {
    weight: 1,
    type: 'invoice.payment_failed',
    data: (random) => ({
      invoiceId: ref('inv', random),
      customerId: ref('cus', random),
      reason: pick(DECLINES, random),
      willRetry: true,
    }),
  },
];

export const SAMPLE_EVENT_TYPES = GENERATORS.map((generator) => generator.type);

export function sampleEvent(random: Random): SampleEvent {
  const total = GENERATORS.reduce((sum, generator) => sum + generator.weight, 0);
  let ticket = random() * total;
  for (const generator of GENERATORS) {
    ticket -= generator.weight;
    if (ticket < 0) return { type: generator.type, data: generator.data(random) };
  }
  throw new Error('random() must be below 1');
}

function pick(options: readonly string[], random: Random): string {
  return options[Math.floor(random() * options.length)] ?? '';
}
function digits(length: number, random: Random): string {
  return Array.from({ length }, () => Math.floor(random() * 10)).join('');
}
function ref(prefix: string, random: Random): string {
  return `${prefix}_${digits(6, random)}`;
}
function amount(random: Random): number {
  return 900 + Math.floor(random() * 48_000);
}
