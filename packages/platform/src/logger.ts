import { trace } from '@opentelemetry/api';
import { pino, type Logger, type LoggerOptions } from 'pino';

export type { Logger };

export function loggerOptions(service: string, level: string): LoggerOptions {
  return {
    level,
    base: { service },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label }) },
    // Ties every log line to the trace it happened in.
    mixin: () => {
      const context = trace.getActiveSpan()?.spanContext();
      return context === undefined ? {} : { traceId: context.traceId, spanId: context.spanId };
    },
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  };
}

export function createLogger(service: string, level: string): Logger {
  return pino(loggerOptions(service, level));
}

/** Lets Nest write its own messages through the same structured logger. */
export function nestLogger(logger: Logger): {
  log: (message: unknown, ...context: unknown[]) => void;
  error: (message: unknown, ...context: unknown[]) => void;
  warn: (message: unknown, ...context: unknown[]) => void;
  debug: (message: unknown, ...context: unknown[]) => void;
} {
  const write =
    (level: 'debug' | 'warn' | 'error') =>
    (message: unknown, ...context: unknown[]): void => {
      const fields = message instanceof Error ? { err: message } : {};
      logger[level](
        { ...fields, context: context.at(-1) },
        message instanceof Error ? message.message : String(message),
      );
    };
  // Nest's start-up chatter is useful when debugging, not on every boot.
  return { log: write('debug'), debug: write('debug'), warn: write('warn'), error: write('error') };
}
