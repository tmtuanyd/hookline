import type { ReactNode } from 'react';
import { Logo } from '../app/logo.tsx';
import { StartDemo } from '../app/start-demo.tsx';
import { ThemeButton } from '../app/theme-button.tsx';
import styles from './landing-page.module.css';
import { Specimen } from './specimen.tsx';

export function LandingPage(): ReactNode {
  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <span className={styles.brand}>
          <Logo /> Hookline
        </span>
        <nav aria-label="Main">
          <a href="/docs">API reference</a>
        </nav>
        <ThemeButton />
      </header>

      <main>
        <section className={styles.hero}>
          <h1>Webhooks that keep trying until they land</h1>
          <div className={styles.lead}>
            <p>
              Hookline takes your events, signs them and delivers them to every endpoint that wants them. When
              a receiver is down it waits, tries again, and shows you each attempt.
            </p>
            <StartDemo />
            <small>
              No sign-up. The workspace has six test receivers and simulated traffic, and is deleted after two
              hours.
            </small>
          </div>
        </section>
        <figure className={styles.figure}>
          <Specimen />
          <figcaption>
            One delivery on the demo schedule, with the longest possible wait after each failure. Random
            jitter makes the real waits shorter.
          </figcaption>
        </figure>

        <section className={styles.try}>
          <h2>Break it on purpose</h2>
          <ol>
            <li>
              <strong>Take a receiver down.</strong> Set any test receiver to “Always fails” and watch the
              retries line up on the board.
            </li>
            <li>
              <strong>See the circuit open.</strong> After five failures in a row Hookline pauses the
              endpoint, so the deliveries behind it keep their attempts.
            </li>
            <li>
              <strong>Bring it back.</strong> One test request goes through, the queue drains, and you can
              replay whatever died in the meantime.
            </li>
          </ol>
        </section>

        <section className={styles.promise}>
          <h2>What is guaranteed</h2>
          <p>
            Delivery is <strong>at least once</strong>. An accepted event is in the database before the API
            answers, and it stays there until a receiver confirms it or its attempts run out. After a crash or
            a lost response the same event can arrive twice, always with the same <code>webhook-id</code>.
            Receivers should store that id and skip repeats. Order is not guaranteed.
          </p>
        </section>
      </main>

      <footer className={styles.footer}>
        <p>A personal project by Tuan Tran. It has no customers, and all traffic in the demo is simulated.</p>
      </footer>
    </div>
  );
}
