import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { ensureLocalPostgres } from './local-postgres.ts';

/**
 * Runs Hookline on this machine: `npm run dev` with reloading and the Vite
 * server, `npm start` with the production build. Uses DATABASE_URL if it is
 * set and an embedded Postgres otherwise.
 */
const isDev = process.argv.includes('--dev');
const root = resolve(import.meta.dirname, '..');

const configuredUrl = process.env['DATABASE_URL'];
const postgres = configuredUrl === undefined ? await ensureLocalPostgres('hookline') : null;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: configuredUrl ?? postgres?.url,
  ...(isDev ? {} : { WEB_DIST: resolve(root, 'apps/web/dist') }),
};

const children: ChildProcess[] = [];
let isStopping = false;

function start(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    if (!isStopping) void stop(code ?? 1);
  });
  return child;
}

async function stop(exitCode: number): Promise<void> {
  if (isStopping) return;
  isStopping = true;
  const running = children.filter((child) => child.exitCode === null && child.signalCode === null);
  await Promise.all(
    running.map(
      (child) =>
        new Promise((done) => {
          child.once('exit', done);
          child.kill('SIGTERM');
        }),
    ),
  );
  await postgres?.stop();
  // Not process.exit(): the embedded Postgres still has a data folder to release.
  process.exitCode = exitCode;
}

// embedded-postgres stops its server on these signals at once. It has to wait
// here until the worker has stored the results of its last requests.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.removeAllListeners(signal);
  process.on(signal, () => void stop(0));
}

await new Promise<void>((done, fail) => {
  const migration = spawn(process.execPath, ['packages/platform/dist/migrate.js'], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  migration.on('exit', (code) => (code === 0 ? done() : fail(new Error('Migrations failed'))));
});

if (isDev) {
  start('npx', ['tsc', '--build', '--watch', '--preserveWatchOutput']);
  start('npx', ['vite', 'apps/web']);
}
const node = isDev ? ['--watch'] : [];
start(process.execPath, [...node, 'apps/api/dist/main.js']);
start(process.execPath, [...node, 'apps/worker/dist/main.js']);
console.log(`\n  Hookline is starting on http://localhost:${isDev ? 4107 : (env['PORT'] ?? 4117)}\n`);
