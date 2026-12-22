import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';

export type ReceivedRequest = { path: string; headers: IncomingHttpHeaders; body: string; at: number };
type Handler = (request: ReceivedRequest, response: ServerResponse) => void;

const PORT = Number(process.env['TEST_RECEIVER_PORT'] ?? 4107);
export const RECEIVER_URL = `http://127.0.0.1:${PORT}`;

/** A customer's server under the control of a test. It records every request it accepts. */
export class TestReceiver {
  readonly requests: ReceivedRequest[] = [];
  handler: Handler = (_, response) => response.writeHead(200).end('ok');
  readonly #server: Server;

  private constructor(server: Server) {
    this.#server = server;
  }

  static start(): Promise<TestReceiver> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          const received = {
            path: request.url ?? '',
            headers: request.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            at: Date.now(),
          };
          receiver.requests.push(received);
          receiver.handler(received, response);
        });
      });
      const receiver = new TestReceiver(server);
      server.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          error.code === 'EADDRINUSE'
            ? new Error(`Port ${PORT} is taken. Stop "npm run dev" or set TEST_RECEIVER_PORT`)
            : error,
        ),
      );
      server.listen(PORT, '127.0.0.1', () => resolve(receiver));
    });
  }

  requestsFor(endpointId: string): ReceivedRequest[] {
    return this.requests.filter((request) => request.path === `/receivers/${endpointId}`);
  }

  reset(): void {
    this.requests.length = 0;
    this.handler = (_, response) => response.writeHead(200).end('ok');
  }

  stop(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }
}
