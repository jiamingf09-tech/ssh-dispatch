import { describe, expect, it } from 'vitest';
import { parseTelemetryOutput } from '../src/main/ssh/telemetryPoller';
import { SlurmScheduler } from '../src/main/scheduler/slurmScheduler';
import { PiSchedulerHarness } from '../src/main/agent/piHarness';
import { filterScheduledJobs, matchesTimeRange } from '../src/shared/jobFilters';
import type { NodeTelemetry, PiSchedulingAnalysis, PublicHostInfo, ScheduledJob } from '../src/shared/types';

function makeHost(id = 'node-1', cores = 64, totalRamMB = 128191): PublicHostInfo {
  return {
    id,
    name: id,
    host: '10.0.0.1',
    port: 22,
    username: 'ubuntu',
    authMethod: 'password',
    hasSudoPassword: true,
    detectedOs: 'Linux',
    detectedArch: 'x86_64',
    cpuCores: cores,
    totalRamMB,
    gpuNames: [],
    smartIntercept: true,
    autoConnect: true,
    createdAt: new Date().toISOString()
  };
}

function makeTelemetry(hostId = 'node-1', cpuPercent = 5, ramUsedMB = 4096, ramTotalMB = 128191): NodeTelemetry {
  return {
    hostId,
    timestamp: Date.now(),
    cpuCores: 64,
    cpuPercent,
    ramUsedMB,
    ramTotalMB,
    loadAvg1m: 0.5,
    loadAvg5m: 0.4,
    loadAvg15m: 0.3,
    gpus: []
  };
}

describe('Scheduler Reliability: Locale Telemetry, Full-Node Capacity & Mid-Flight Cancel', () => {
  it('parses locale-safe tagged telemetry accurately and retains legacy 4-line fallback', () => {
    const tagged = [
      'CORES=64',
      'CPU_PCT=12.4',
      'RAM_MB=18432 128191',
      'LOAD=0.85 0.60 0.45',
      '___GPU___',
      '0, NVIDIA RTX A6000, 30, 12000, 46068, 42'
    ].join('\n');

    const parsed = parseTelemetryOutput('xiaohan', tagged);
    expect(parsed.cpuCores).toBe(64);
    expect(parsed.cpuPercent).toBe(12.4);
    expect(parsed.ramUsedMB).toBe(18432);
    expect(parsed.ramTotalMB).toBe(128191);
    expect(parsed.loadAvg1m).toBe(0.85);
    expect(parsed.gpus).toHaveLength(1);
    expect(parsed.gpus[0].memoryTotalMB).toBe(46068);

    const legacy = parseTelemetryOutput(
      'legacy',
      '8\n22.5\n8192 32768\n0.45 0.30 0.25\n___GPU___\n'
    );
    expect(legacy.cpuCores).toBe(8);
    expect(legacy.ramUsedMB).toBe(8192);
    expect(legacy.ramTotalMB).toBe(32768);
  });

  it('runs a full-node 94% CPU job immediately on an idle server and queues a second competing job', async () => {
    const host = makeHost('big-node', 64, 128191);
    const tel = makeTelemetry('big-node', 5.5, 4096, 128191);

    const fullNodeAnalysis: PiSchedulingAnalysis = {
      resourceEstimate: {
        cpuCores: 60,
        cpuPercent: 94,
        ramMB: 8000,
        requiresGpu: false,
        gpuConfidence: 'none',
        gpuCount: 0,
        vramMB: 0,
        estimatedDurationSec: 10800,
        durationLabel: '~3h'
      },
      decision: 'RUN_NOW',
      targetNodeId: 'big-node',
      canCoRunWithExisting: true,
      explanationZh: '60/64 cores',
      explanationEn: '60/64 cores',
      source: 'pi_agent'
    };

    const fakeHarness = {
      analyzeCommand: async () => fullNodeAnalysis
    } as unknown as PiSchedulerHarness;

    const executed: string[] = [];
    let releaseJob1!: () => void;

    const scheduler = new SlurmScheduler(
      {
        listHosts: () => [host],
        getConnectedHostIds: () => ['big-node'],
        getTelemetry: () => tel,
        getAllTelemetry: () => [tel],
        getActiveLlmConfig: () => undefined,
        execCommand: async (_id, cmd) => {
          executed.push(cmd);
          if (cmd.includes('job1')) {
            await new Promise<void>((resolve) => {
              releaseJob1 = resolve;
            });
          }
          return { stdout: 'ok\n', stderr: '', exitCode: 0 };
        },
        readRemoteFileHead: async () => ''
      },
      { piHarness: fakeHarness }
    );

    const p1 = scheduler.submitCommand({
      requestedNode: 'big-node',
      command: 'python3 job1.py',
      source: 'cli',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));

    // Must NOT deadlock in queued! Must be running immediately.
    expect(executed).toEqual(['python3 job1.py']);

    // Second 94% job while job1 is running MUST queue
    const p2 = scheduler.submitCommand({
      requestedNode: 'big-node',
      command: 'python3 job2.py',
      source: 'cli',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(scheduler.listJobs().some((j) => j.command === 'python3 job2.py' && j.status === 'queued')).toBe(
      true
    );

    // Finish job1 -> job2 drains and completes
    releaseJob1();
    const [j1, j2] = await Promise.all([p1, p2]);
    expect(j1.status).toBe('completed');
    expect(j2.status).toBe('completed');
    expect(executed).toEqual(['python3 job1.py', 'python3 job2.py']);
    scheduler.dispose();
  });

  it('cancelling during analyzing prevents execution and keeps status cancelled', async () => {
    const host = makeHost('node-1');
    const tel = makeTelemetry('node-1');
    let execCalled = false;

    const slowHarness = {
      analyzeCommand: async ({ signal }: { signal?: AbortSignal }) => {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 400);
          signal?.addEventListener('abort', () => {
            clearTimeout(t);
            resolve(undefined);
          });
        });
        return {
          resourceEstimate: {
            cpuCores: 1,
            cpuPercent: 10,
            ramMB: 128,
            requiresGpu: false,
            gpuConfidence: 'none',
            gpuCount: 0,
            vramMB: 0,
            estimatedDurationSec: 10,
            durationLabel: '~10s'
          },
          decision: 'RUN_NOW',
          targetNodeId: 'node-1',
          canCoRunWithExisting: true,
          explanationZh: 'ok',
          explanationEn: 'ok',
          source: 'pi_agent'
        } as PiSchedulingAnalysis;
      }
    } as unknown as PiSchedulerHarness;

    const scheduler = new SlurmScheduler(
      {
        listHosts: () => [host],
        getConnectedHostIds: () => ['node-1'],
        getTelemetry: () => tel,
        getAllTelemetry: () => [tel],
        getActiveLlmConfig: () => undefined,
        execCommand: async () => {
          execCalled = true;
          return { stdout: 'BAD', stderr: '', exitCode: 0 };
        },
        readRemoteFileHead: async () => ''
      },
      { piHarness: slowHarness }
    );

    const submitted = await scheduler.submitCommand({
      requestedNode: 'node-1',
      command: 'python3 should_cancel_during_analysis.py',
      source: 'cli',
      wait: false
    });
    expect(submitted.status).toBe('analyzing');

    await new Promise((r) => setTimeout(r, 40));
    const cancelled = await scheduler.cancelJob(submitted.id);
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.exitCode).toBe(130);
    expect(cancelled?.queuePosition).toBeUndefined();

    await new Promise((r) => setTimeout(r, 500));
    const after = scheduler.getJob(submitted.id);
    expect(after?.status).toBe('cancelled');
    expect(execCalled).toBe(false);
    scheduler.dispose();
  });

  it('cancelling during queued and running updates status cleanly, resolves waiters, and drains remaining queue', async () => {
    const host = makeHost('node-1', 32, 32768);
    const tel = makeTelemetry('node-1', 10, 2048, 32768);

    const heavyAnalysis: PiSchedulingAnalysis = {
      resourceEstimate: {
        cpuCores: 20,
        cpuPercent: 60,
        ramMB: 4096,
        requiresGpu: false,
        gpuConfidence: 'none',
        gpuCount: 0,
        vramMB: 0,
        estimatedDurationSec: 60,
        durationLabel: '~1m'
      },
      decision: 'RUN_NOW',
      targetNodeId: 'node-1',
      canCoRunWithExisting: true,
      explanationZh: '60%',
      explanationEn: '60%',
      source: 'pi_agent'
    };

    const fakeHarness = {
      analyzeCommand: async () => heavyAnalysis
    } as unknown as PiSchedulerHarness;

    let runningSignalAborted = false;
    const scheduler = new SlurmScheduler(
      {
        listHosts: () => [host],
        getConnectedHostIds: () => ['node-1'],
        getTelemetry: () => tel,
        getAllTelemetry: () => [tel],
        getActiveLlmConfig: () => undefined,
        execCommand: async (_id, cmd, opts) => {
          if (cmd.includes('long_running')) {
            await new Promise<void>((resolve) => {
              opts?.signal?.addEventListener(
                'abort',
                () => {
                  runningSignalAborted = true;
                  resolve();
                },
                { once: true }
              );
            });
            return { stdout: '', stderr: '', exitCode: 130 };
          }
          return { stdout: `done:${cmd}\n`, stderr: '', exitCode: 0 };
        },
        readRemoteFileHead: async () => ''
      },
      { piHarness: fakeHarness }
    );

    const j1Promise = scheduler.submitCommand({
      requestedNode: 'node-1',
      command: 'python3 long_running.py',
      source: 'cli',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));

    const j2Promise = scheduler.submitCommand({
      requestedNode: 'node-1',
      command: 'python3 queued_to_cancel.py',
      source: 'cli',
      wait: true
    });
    const j3Promise = scheduler.submitCommand({
      requestedNode: 'node-1',
      command: 'python3 queued_survivor.py',
      source: 'cli',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));

    const all = scheduler.listJobs();
    const j2Id = all.find((j) => j.command.includes('queued_to_cancel'))!.id;
    const j1Id = all.find((j) => j.command.includes('long_running'))!.id;

    // Cancel queued job j2 -> waiter resolves immediately with status 'cancelled'
    const c2 = await scheduler.cancelJob(j2Id);
    expect(c2?.status).toBe('cancelled');
    expect(c2?.queuePosition).toBeUndefined();
    const j2Result = await j2Promise;
    expect(j2Result.status).toBe('cancelled');

    // Cancel running job j1 -> abort signal fires, j3 drains and completes
    const c1 = await scheduler.cancelJob(j1Id);
    expect(c1?.status).toBe('cancelled');
    expect(runningSignalAborted).toBe(true);

    const [j1Result, j3Result] = await Promise.all([j1Promise, j3Promise]);
    expect(j1Result.status).toBe('cancelled');
    expect(j3Result.status).toBe('completed');
    expect(j3Result.stdout).toContain('done:python3 queued_survivor.py');

    // Deleting a completed job removes it cleanly and emits onJobDeleted
    const removed = await scheduler.deleteJob(j3Result.id);
    expect(removed).toBe(true);
    expect(scheduler.getJob(j3Result.id)).toBeUndefined();
    expect(scheduler.listJobs().some((j) => j.id === j3Result.id)).toBe(false);
    scheduler.dispose();
  });

  it('filters jobs by status tabs and completed time ranges (today, week, month, older)', () => {
    // Wednesday 2026-12-16 14:00 local time
    const now = new Date(2026, 11, 16, 14, 0, 0);
    const makeJob = (id: string, status: ScheduledJob['status'], finishedAt: Date): ScheduledJob => ({
      id,
      command: `cmd-${id}`,
      requestedNode: 'jiaming-linux',
      resolvedNodeName: 'jiaming-linux',
      source: 'cli',
      status,
      tier: 'compute',
      stdout: '',
      stderr: '',
      createdAt: finishedAt.getTime() - 1000,
      finishedAt: finishedAt.getTime()
    });

    const jToday = makeJob('today', 'completed', new Date(2026, 11, 16, 9, 30, 0));
    const jWeek = makeJob('week', 'completed', new Date(2026, 11, 14, 10, 0, 0)); // Monday of same week
    const jMonth = makeJob('month', 'completed', new Date(2026, 11, 3, 12, 0, 0)); // Earlier in Dec
    const jOlder = makeJob('older', 'completed', new Date(2026, 10, 20, 12, 0, 0)); // November
    const jRunning: ScheduledJob = {
      ...makeJob('run', 'running', now),
      finishedAt: undefined
    };
    const jQueued: ScheduledJob = {
      ...makeJob('queue', 'queued', now),
      finishedAt: undefined
    };
    const jFailed = makeJob('fail', 'cancelled', new Date(2026, 11, 16, 11, 0, 0));

    const all = [jToday, jWeek, jMonth, jOlder, jRunning, jQueued, jFailed];

    expect(filterScheduledJobs(all, 'running', 'all', '', now).map((j) => j.id)).toEqual(['run']);
    expect(filterScheduledJobs(all, 'queued', 'all', '', now).map((j) => j.id)).toEqual(['queue']);
    expect(filterScheduledJobs(all, 'failed', 'all', '', now).map((j) => j.id)).toEqual(['fail']);

    expect(filterScheduledJobs(all, 'completed', 'today', '', now).map((j) => j.id)).toEqual(['today']);
    expect(filterScheduledJobs(all, 'completed', 'week', '', now).map((j) => j.id)).toEqual([
      'today',
      'week'
    ]);
    expect(filterScheduledJobs(all, 'completed', 'month', '', now).map((j) => j.id)).toEqual([
      'today',
      'week',
      'month'
    ]);
    expect(filterScheduledJobs(all, 'completed', 'older', '', now).map((j) => j.id)).toEqual(['older']);

    expect(matchesTimeRange(jToday.finishedAt!, 'today', now)).toBe(true);
    expect(matchesTimeRange(jOlder.finishedAt!, 'older', now)).toBe(true);
    expect(filterScheduledJobs(all, 'completed', 'all', 'cmd-month', now).map((j) => j.id)).toEqual([
      'month'
    ]);
  });
});
