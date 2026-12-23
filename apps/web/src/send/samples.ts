/** Invented payloads to start from. */
export const SAMPLES: Record<string, Record<string, unknown>> = {
  'invoice.paid': {
    invoiceId: 'inv_204718',
    customerId: 'cus_880142',
    currency: 'usd',
    amountPaid: 12_900,
    method: { type: 'card', last4: '4242' },
  },
  'order.created': {
    orderId: 'ord_551930',
    customerId: 'cus_880142',
    currency: 'usd',
    total: 8_450,
    items: [
      { sku: 'sku_118204', quantity: 2 },
      { sku: 'sku_730091', quantity: 1 },
    ],
  },
  'order.shipped': {
    orderId: 'ord_551930',
    carrier: 'DHL',
    trackingNumber: '004829175536',
    destination: { country: 'SG' },
  },
  'invoice.payment_failed': {
    invoiceId: 'inv_204719',
    customerId: 'cus_310877',
    reason: 'card_declined',
    willRetry: true,
  },
  'subscription.updated': {
    subscriptionId: 'sub_662013',
    customerId: 'cus_310877',
    plan: { from: 'starter', to: 'team' },
    seats: 12,
  },
};

export const FIRST_TYPE = 'invoice.paid';

export const formatSample = (type: string): string => JSON.stringify(SAMPLES[type] ?? {}, null, 2);
