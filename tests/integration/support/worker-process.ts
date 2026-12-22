import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const ENTRY = resolve(import.meta.dirname, '../../../apps/worker/dist/main.js');

/** A real worker in its own process, so that a test can kill it for real. */
export class WorkerProcess {
  readonly logs: string[] = [];
  readonly #child: ChildProcess;
  readonly #exited: Promise<number | null>;

  private constructor(child: ChildProcess) {
    this.#child = child;
    this.#exited = new Promise((done) => child.once('exit', (code) => done(code)));
  }

  static start(env: Record<string, string>): Promise<WorkerProcess> {
    const child = spawn(process.execPath, [ENTRY], {
      env: { ...process.env, LOG_LEVEL: 'info', ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const worker = new WorkerProcess(child);
    return new Promise((done, fail) => {
      createInterface({ input: child.stdout }).on('line', (line) => {
        worker.logs.push(line);
        if (line.includes('worker started')) done(worker);
      });
      child.once('exit', (code) =>
        fail(new Error(`The worker stopped with code ${code}:\n${worker.logs.join('\n')}`)),
      );
    });
  }

  /** Like a crash or the loss of the machine: no handler runs. */
  async kill(): Promise<void> {
    this.#child.kill('SIGKILL');
    await this.#exited;
  }

  /** What an orchestrator does during a deployment. */
  terminate(): Promise<number | null> {
    this.#child.kill('SIGTERM');
    return this.#exited;
  }
}
