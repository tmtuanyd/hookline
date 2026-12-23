/** Snippets follow the composer, so what is copied sends exactly what is on the screen. */
export function curlSnippet(baseUrl: string, type: string, data: string): string {
  const body = JSON.stringify({ type, data: JSON.parse(data) as unknown });
  return [
    `curl ${baseUrl}/v1/events \\`,
    '  -H "Authorization: Bearer $HOOKLINE_API_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    '  -H "Idempotency-Key: $(uuidgen)" \\',
    // A single quote would end the shell string.
    `  -d '${body.replaceAll("'", String.raw`'\''`)}'`,
  ].join('\n');
}

export function sdkSnippet(baseUrl: string, type: string, data: string): string {
  const literal = JSON.stringify(JSON.parse(data), null, 2).replaceAll('\n', '\n  ');
  return `import { Hookline } from '@hookline/sdk';

const hookline = new Hookline({
  apiKey: process.env.HOOKLINE_API_KEY,
  baseUrl: '${baseUrl}',
});

await hookline.events.send({
  type: '${type}',
  data: ${literal},
});`;
}

export const VERIFY_SNIPPET = `import { verify, WebhookVerificationError } from '@hookline/sdk';

export async function receive(request: Request) {
  // The signature covers the exact bytes, so read text, not JSON.
  const body = await request.text();
  let event;
  try {
    event = await verify({ headers: request.headers, body, secret: process.env.WEBHOOK_SECRET });
  } catch (error) {
    if (error instanceof WebhookVerificationError) return new Response(null, { status: 401 });
    throw error;
  }
  // Delivery is at least once. Store this id with a unique
  // constraint and skip events you have already processed.
  const id = request.headers.get('webhook-id');
  await processOnce(id, event);
  return new Response(null, { status: 204 });
}`;
