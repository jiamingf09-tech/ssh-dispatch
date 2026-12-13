import type { ScheduledJob } from './types';

export type JobStatusFilter = 'all' | 'running' | 'queued' | 'completed' | 'failed';
export type CompletedTimeRange = 'all' | 'today' | 'week' | 'month' | 'older';

export function isActiveJobStatus(status: ScheduledJob['status']): boolean {
  return (
    status === 'running' ||
    status === 'queued' ||
    status === 'analyzing' ||
    status === 'probing_gpu'
  );
}

export function matchesStatusFilter(job: ScheduledJob, filter: JobStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'running') {
    return job.status === 'running' || job.status === 'analyzing' || job.status === 'probing_gpu';
  }
  if (filter === 'queued') {
    return job.status === 'queued';
  }
  if (filter === 'completed') {
    return job.status === 'completed';
  }
  return (
    job.status === 'failed' ||
    job.status === 'terminated_gpu_mismatch' ||
    job.status === 'cancelled'
  );
}

export function getTimeBoundaries(now = new Date()): {
  todayStart: number;
  weekStart: number;
  monthStart: number;
} {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // Monday as start of week (0=Sun -> offset 6, 1=Mon -> offset 0, ...)
  const day = now.getDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  const weekStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - mondayOffset
  ).getTime();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  return { todayStart, weekStart, monthStart };
}

export function matchesTimeRange(
  timestampMs: number,
  range: CompletedTimeRange,
  now = new Date()
): boolean {
  if (range === 'all') return true;
  const { todayStart, weekStart, monthStart } = getTimeBoundaries(now);
  if (range === 'today') return timestampMs >= todayStart;
  if (range === 'week') return timestampMs >= weekStart;
  if (range === 'month') return timestampMs >= monthStart;
  // 'older': before start of this month
  return timestampMs < monthStart;
}

export function filterScheduledJobs(
  jobs: ScheduledJob[],
  statusFilter: JobStatusFilter,
  timeRange: CompletedTimeRange,
  searchQuery = '',
  now = new Date()
): ScheduledJob[] {
  const q = searchQuery.trim().toLowerCase();
  return jobs.filter((job) => {
    if (!matchesStatusFilter(job, statusFilter)) return false;

    if (statusFilter === 'completed' || statusFilter === 'failed') {
      const refTime = job.finishedAt ?? job.createdAt;
      if (!matchesTimeRange(refTime, timeRange, now)) return false;
    }

    if (q) {
      const hay = `${job.command} ${job.resolvedNodeName || ''} ${job.requestedNode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
