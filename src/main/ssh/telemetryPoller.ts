import type { Client } from 'ssh2';
import type { GpuTelemetry, NodeTelemetry } from '../../shared/types';
import { execOnClient } from './osProbe';

const TELEMETRY_CMD = [
  'LC_ALL=C',
  'echo "CORES=$(nproc 2>/dev/null || echo 1)"',
  "awk '/^cpu /{u1=$2+$4; t1=$2+$4+$5} END{print u1, t1}' /proc/stat 2>/dev/null > /tmp/.sshd_cpu_$$ || true",
  'sleep 0.2',
  "awk -v prev=\"$(cat /tmp/.sshd_cpu_$$ 2>/dev/null)\" '/^cpu /{split(prev,p,\" \"); u2=$2+$4; t2=$2+$4+$5; du=u2-p[1]; dt=t2-p[2]; if(dt>0) printf \"CPU_PCT=%.1f\\n\", du*100/dt; else if(t2>0) printf \"CPU_PCT=%.1f\\n\", u2*100/t2; else print \"CPU_PCT=0\"}' /proc/stat 2>/dev/null; rm -f /tmp/.sshd_cpu_$$",
  "awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} /^MemFree:/{f=$2} END{avail=(a>0?a:f); used=(t>avail?t-avail:0); printf \"RAM_MB=%d %d\\n\", int(used/1024), int(t/1024)}' /proc/meminfo 2>/dev/null || echo 'RAM_MB=0 0'",
  'echo "LOAD=$(cut -d" " -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")"',
  'echo "___GPU___"',
  'nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null || true'
].join('; ');

export function parseTelemetryOutput(hostId: string, stdout: string): NodeTelemetry {
  const [sysPart, gpuPart = ''] = stdout.split('___GPU___');
  const lines = sysPart
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let cpuCores = 1;
  let cpuPercent = 0;
  let ramUsedMB = 0;
  let ramTotalMB = 0;
  let l1 = '0';
  let l5 = '0';
  let l15 = '0';

  const hasTaggedOutput = lines.some((l) => /^(CORES|CPU_PCT|RAM_MB|LOAD)=/.test(l));

  if (hasTaggedOutput) {
    for (const line of lines) {
      if (line.startsWith('CORES=')) {
        cpuCores = Math.max(1, parseInt(line.slice(6), 10) || 1);
      } else if (line.startsWith('CPU_PCT=')) {
        cpuPercent = Math.min(100, Math.max(0, parseFloat(line.slice(8)) || 0));
      } else if (line.startsWith('RAM_MB=')) {
        const [u = '0', t = '0'] = line.slice(7).trim().split(/\s+/);
        ramUsedMB = Math.max(0, parseInt(u, 10) || 0);
        ramTotalMB = Math.max(0, parseInt(t, 10) || 0);
      } else if (line.startsWith('LOAD=')) {
        const parts = line.slice(5).trim().split(/\s+/);
        l1 = parts[0] ?? '0';
        l5 = parts[1] ?? '0';
        l15 = parts[2] ?? '0';
      }
    }
  } else {
    // Legacy 4-line fallback for mock test fixtures
    cpuCores = Math.max(1, parseInt(lines[0] ?? '1', 10) || 1);
    cpuPercent = Math.min(100, Math.max(0, parseFloat(lines[1] ?? '0') || 0));
    const [ramUsedStr = '0', ramTotalStr = '0'] = (lines[2] ?? '0 0').split(/\s+/);
    ramUsedMB = Math.max(0, parseInt(ramUsedStr, 10) || 0);
    ramTotalMB = Math.max(0, parseInt(ramTotalStr, 10) || 0);
    const loadParts = (lines[3] ?? '0 0 0').split(/\s+/);
    l1 = loadParts[0] ?? '0';
    l5 = loadParts[1] ?? '0';
    l15 = loadParts[2] ?? '0';
  }

  const gpus: GpuTelemetry[] = [];
  for (const rawLine of gpuPart.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().includes('not found') || line.toLowerCase().includes('failed')) {
      continue;
    }
    const cols = line.split(',').map((c) => c.trim());
    if (cols.length >= 5) {
      gpus.push({
        index: parseInt(cols[0], 10) || gpus.length,
        name: cols[1] || 'NVIDIA GPU',
        utilizationPercent: parseFloat(cols[2]) || 0,
        memoryUsedMB: parseFloat(cols[3]) || 0,
        memoryTotalMB: parseFloat(cols[4]) || 0,
        temperatureC: cols[5] ? parseFloat(cols[5]) || undefined : undefined
      });
    }
  }

  return {
    hostId,
    timestamp: Date.now(),
    cpuCores,
    cpuPercent,
    ramUsedMB,
    ramTotalMB,
    loadAvg1m: parseFloat(l1) || 0,
    loadAvg5m: parseFloat(l5) || 0,
    loadAvg15m: parseFloat(l15) || 0,
    gpus
  };
}

export async function sampleNodeTelemetry(hostId: string, client: Client): Promise<NodeTelemetry> {
  const { stdout } = await execOnClient(client, TELEMETRY_CMD, { timeoutMs: 6000 });
  return parseTelemetryOutput(hostId, stdout);
}
