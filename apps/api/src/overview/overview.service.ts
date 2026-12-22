import type { Bucket, Overview, OverviewWindow, Stats } from '@hookline/core';
import { Pool, rows } from '@hookline/platform';
import { Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';

const MINUTE = 60_000;
const WINDOWS: Record<OverviewWindow, { lengthMs: number; bucketMs: number }> = {
  '15m': { lengthMs: 15 * MINUTE, bucketMs: MINUTE / 2 },
  '1h': { lengthMs: 60 * MINUTE, bucketMs: 2 * MINUTE },
};

type GroupRow = {
  /** Null on rows that sum over every endpoint, or over the whole window. */
  endpoint_id: string | null;
  at: Date | null;
  attempts: number;
  succeeded: number;
  percentiles: [number, number, number] | null;
};

@Injectable()
export class OverviewService {
  constructor(private readonly pool: Pool) {}

  async get(scope: WorkspaceScope, window: OverviewWindow): Promise<Overview> {
    const { lengthMs, bucketMs } = WINDOWS[window];
    // Whole buckets, so bars do not change height only because time passed.
    const to = new Date(Math.ceil(Date.now() / bucketMs) * bucketMs);
    const from = new Date(to.getTime() - lengthMs);

    // One scan answers four questions: per endpoint and bucket, per endpoint, per bucket and in total.
    const groups = await rows<GroupRow>(
      this.pool,
      `select endpoint_id, date_bin($4 * interval '1 millisecond', started_at, $2) as at,
              count(*)::int as attempts,
              count(*) filter (where outcome = 'succeeded')::int as succeeded,
              percentile_cont(array[0.5, 0.95, 0.99]) within group (order by duration_ms) as percentiles
       from attempts
       where workspace_id = $1 and started_at >= $2 and started_at < $3 and outcome not in ('in_flight', 'lost')
       group by grouping sets ((endpoint_id, at), (endpoint_id), (at), ())
       order by at`,
      [scope.workspaceId, from, to, bucketMs],
    );

    const series = (endpointId: string | null): { stats: Stats; buckets: Bucket[] } => {
      const own = groups.filter((row) => row.endpoint_id === endpointId);
      return {
        stats: toStats(own.find((row) => row.at === null)),
        buckets: own.flatMap((row) => (row.at === null ? [] : [toBucket(row, row.at)])),
      };
    };
    const endpointIds = [...new Set(groups.flatMap((row) => row.endpoint_id ?? []))];
    return {
      window,
      bucketMs,
      from: from.toISOString(),
      to: to.toISOString(),
      total: series(null),
      lanes: endpointIds.map((endpointId) => ({ endpointId, ...series(endpointId) })),
    };
  }
}

function toStats(row: GroupRow | undefined): Stats {
  return { attempts: row?.attempts ?? 0, succeeded: row?.succeeded ?? 0, ...toPercentiles(row) };
}

function toBucket(row: GroupRow, at: Date): Bucket {
  return {
    at: at.toISOString(),
    succeeded: row.succeeded,
    failed: row.attempts - row.succeeded,
    ...toPercentiles(row),
  };
}

function toPercentiles(row: GroupRow | undefined): Pick<Stats, 'p50' | 'p95' | 'p99'> {
  const [p50, p95, p99] = row?.percentiles ?? [];
  const round = (value: number | null | undefined): number | null =>
    value == null ? null : Math.round(value);
  return { p50: round(p50), p95: round(p95), p99: round(p99) };
}
