import { useMemo, useState, type ReactNode } from 'react';
import { CopyButton } from '../ui/copy-button.tsx';
import { toJsonLines, visibleLines, type JsonLine } from './json-lines.ts';
import styles from './code-view.module.css';

/** A body as it was sent or received: JSON is formatted and can be folded, anything else is shown as it is. */
export function BodyView({ body, label }: { body: string; label: string }): ReactNode {
  const lines = useMemo(() => toJsonLines(body), [body]);
  return (
    <figure className={styles.view} aria-label={label}>
      <div className={styles.tools}>
        <CopyButton text={body} />
      </div>
      {lines === null ? <pre className={styles.plain}>{body}</pre> : <JsonLines lines={lines} />}
    </figure>
  );
}

function JsonLines({ lines }: { lines: JsonLine[] }): ReactNode {
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (index: number): void =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  return (
    <ol className={styles.lines}>
      {visibleLines(lines, folded).map((index) => {
        const line = lines[index];
        if (line === undefined) return null;
        const isFolded = folded.has(index);
        return (
          <li key={index} className={styles.line}>
            <span className={styles.number} aria-hidden="true">
              {index + 1}
            </span>
            {line.closesAt === null || index === 0 ? (
              <span className={styles.fold} />
            ) : (
              <button
                type="button"
                className={styles.fold}
                aria-expanded={!isFolded}
                aria-label={`Line ${index + 1}, ${line.summary?.split(' ').slice(0, 2).join(' ') ?? ''}`}
                onClick={() => toggle(index)}
              >
                <svg viewBox="0 0 10 10" aria-hidden="true">
                  <path d="M3 1.5 7 5 3 8.500" />
                </svg>
              </button>
            )}
            <code style={{ paddingInlineStart: `${line.indent * 2}ch` }}>
              {line.tokens.map((token, i) => (
                <span key={i} data-kind={token.kind}>
                  {token.text}
                </span>
              ))}
              {isFolded && <span className={styles.summary}> {line.summary}</span>}
            </code>
          </li>
        );
      })}
    </ol>
  );
}

/** Source code to copy. */
export function Snippet({ code, label }: { code: string; label: string }): ReactNode {
  return (
    <figure className={styles.view} aria-label={label}>
      <div className={styles.tools}>
        <CopyButton text={code} />
      </div>
      <pre className={styles.plain} tabIndex={0}>
        {code}
      </pre>
    </figure>
  );
}
