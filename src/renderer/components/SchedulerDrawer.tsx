import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Cpu,
  Play,
  Square,
  AlertOctagon,
  Clock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Search,
  Copy,
  Trash2,
  ChevronsUpDown
} from 'lucide-react';
import type { Locale, PublicHostInfo, ScheduledJob } from '../../shared/types';
import {
  filterScheduledJobs,
  isActiveJobStatus,
  matchesStatusFilter,
  type CompletedTimeRange,
  type JobStatusFilter
} from '../../shared/jobFilters';

interface SchedulerDrawerProps {
  locale: Locale;
  hosts: PublicHostInfo[];
  jobs: ScheduledJob[];
  onClose: () => void;
  onCancelJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
  onDeleteManyJobs: (jobIds: string[]) => void;
  onSubmitJob: (node: string, command: string) => void;
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export const SchedulerDrawer: React.FC<SchedulerDrawerProps> = ({
  locale,
  hosts,
  jobs,
  onClose,
  onCancelJob,
  onDeleteJob,
  onDeleteManyJobs,
  onSubmitJob
}) => {
  const [command, setCommand] = useState('');
  const [targetNode, setTargetNode] = useState('auto');

  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>('all');
  const [timeRange, setTimeRange] = useState<CompletedTimeRange>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    job: ScheduledJob;
  } | null>(null);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const counts = useMemo(() => {
    return {
      all: jobs.length,
      running: jobs.filter((j) => matchesStatusFilter(j, 'running')).length,
      queued: jobs.filter((j) => matchesStatusFilter(j, 'queued')).length,
      completed: jobs.filter((j) => matchesStatusFilter(j, 'completed')).length,
      failed: jobs.filter((j) => matchesStatusFilter(j, 'failed')).length
    };
  }, [jobs]);

  const filteredJobs = useMemo(
    () => filterScheduledJobs(jobs, statusFilter, timeRange, searchQuery),
    [jobs, statusFilter, timeRange, searchQuery]
  );

  const toggleExpand = (jobId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const allVisibleExpanded =
    filteredJobs.length > 0 && filteredJobs.every((j) => expandedIds.has(j.id));

  const toggleExpandAll = () => {
    if (allVisibleExpanded) {
      setExpandedIds(new Set());
    } else {
      setExpandedIds(new Set(filteredJobs.map((j) => j.id)));
    }
  };

  const finishedJobIds = useMemo(
    () => jobs.filter((j) => !isActiveJobStatus(j.status)).map((j) => j.id),
    [jobs]
  );

  const handleRun = (e: React.FormEvent) => {
    e.preventDefault();
    if (!command.trim()) return;
    onSubmitJob(targetNode, command.trim());
    setCommand('');
  };

  const statusTabs: Array<{ id: JobStatusFilter; labelZh: string; labelEn: string; count: number }> = [
    { id: 'all', labelZh: '全部', labelEn: 'All', count: counts.all },
    { id: 'running', labelZh: '正在运行', labelEn: 'Running', count: counts.running },
    { id: 'queued', labelZh: '排队', labelEn: 'Queued', count: counts.queued },
    { id: 'completed', labelZh: '已完成', labelEn: 'Completed', count: counts.completed },
    { id: 'failed', labelZh: '异常/取消', labelEn: 'Failed', count: counts.failed }
  ];

  const timeTabs: Array<{ id: CompletedTimeRange; labelZh: string; labelEn: string }> = [
    { id: 'all', labelZh: '全部时间', labelEn: 'All Time' },
    { id: 'today', labelZh: '今日', labelEn: 'Today' },
    { id: 'week', labelZh: '本周', labelEn: 'This Week' },
    { id: 'month', labelZh: '本月', labelEn: 'This Month' },
    { id: 'older', labelZh: '更久', labelEn: 'Older' }
  ];

  const openCardContextMenu = (e: React.MouseEvent, job: ScheduledJob) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 196;
    const menuHeight = 190;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
    setContextMenu({ x, y, job });
  };

  return (
    <div className="w-[470px] border-l border-slate-800 bg-[#0d1320] flex flex-col h-full shrink-0">
      {/* Header */}
      <div className="h-11 px-4 border-b border-slate-800 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-amber-400" />
          <span className="text-xs font-semibold text-white">
            {locale === 'zh' ? 'Pi Agent Slurm 调度队列' : 'Pi Agent Slurm Queue'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Scheduled Submit */}
      <form onSubmit={handleRun} className="p-3 border-b border-slate-800 space-y-2 bg-[#101829] shrink-0">
        <div className="flex items-center gap-2">
          <select
            value={targetNode}
            onChange={(e) => setTargetNode(e.target.value)}
            className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-slate-200 max-w-[130px]"
          >
            <option value="auto">auto (Pi 智能选节点)</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={
              locale === 'zh' ? '提交命令给 Pi 调度器分析执行...' : 'Submit command via Pi scheduler...'
            }
            className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-white min-w-0"
          />
          <button
            type="submit"
            className="p-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white cursor-pointer shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>

      {/* Status Filter Tabs */}
      <div className="px-3 pt-2.5 pb-2 border-b border-slate-800/80 space-y-2 bg-[#0b101b] shrink-0">
        <div className="flex flex-wrap gap-1">
          {statusTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.id);
                  if (tab.id !== 'completed' && tab.id !== 'failed') {
                    setTimeRange('all');
                  }
                }}
                className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 cursor-pointer transition ${
                  active
                    ? 'bg-blue-600/25 border border-blue-500/40 text-blue-200 font-medium'
                    : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{locale === 'zh' ? tab.labelZh : tab.labelEn}</span>
                <span className="px-1 rounded bg-slate-950/80 text-[10px] font-mono text-slate-300">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Time-Range Sub-Filter for Completed / Failed */}
        {(statusFilter === 'completed' || statusFilter === 'failed') && (
          <div className="flex items-center gap-1 flex-wrap pt-0.5">
            {timeTabs.map((tt) => (
              <button
                key={tt.id}
                type="button"
                onClick={() => setTimeRange(tt.id)}
                className={`px-2 py-0.5 rounded-md text-[10px] cursor-pointer transition ${
                  timeRange === tt.id
                    ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-medium'
                    : 'bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {locale === 'zh' ? tt.labelZh : tt.labelEn}
              </button>
            ))}
          </div>
        )}

        {/* Search & Expand/Collapse All */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={locale === 'zh' ? '筛选命令或节点...' : 'Filter command or node...'}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 pl-7 pr-2 py-1 text-[11px] text-white focus:outline-none focus:border-blue-500"
            />
          </div>
          <button
            type="button"
            onClick={toggleExpandAll}
            disabled={filteredJobs.length === 0}
            className="px-2 py-1 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer shrink-0"
            title={locale === 'zh' ? '展开或收起全部命令卡片' : 'Expand or collapse all cards'}
          >
            <ChevronsUpDown className="w-3 h-3" />
            <span>
              {allVisibleExpanded
                ? locale === 'zh' ? '全部收起' : 'Collapse'
                : locale === 'zh' ? '全部展开' : 'Expand'}
            </span>
          </button>
        </div>
      </div>

      {/* Job List */}
      <div
        className="flex-1 overflow-y-auto p-3 space-y-2"
        onScroll={() => {
          if (contextMenu) setContextMenu(null);
        }}
      >
        {filteredJobs.length === 0 ? (
          <div className="text-center text-xs text-slate-500 py-10">
            {jobs.length === 0
              ? locale === 'zh' ? '暂无调度任务记录' : 'No scheduled jobs yet'
              : locale === 'zh' ? '当前筛选条件下暂无任务卡片' : 'No matching jobs for current filter'}
          </div>
        ) : (
          filteredJobs.map((job) => {
            const isActive = isActiveJobStatus(job.status);
            const isExpanded = expandedIds.has(job.id);
            const refTime = job.finishedAt ?? job.createdAt;

            return (
              <div
                key={job.id}
                onContextMenu={(e) => openCardContextMenu(e, job)}
                className="rounded-xl border border-slate-800 bg-[#111827] hover:border-slate-700/90 p-2.5 space-y-2 text-xs transition"
              >
                {/* Card Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => toggleExpand(job.id)}
                      className="p-0.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
                      title={isExpanded ? 'Collapse' : 'Expand'}
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {job.status === 'terminated_gpu_mismatch' || job.status === 'failed' ? (
                      <AlertOctagon className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    ) : job.status === 'queued' ? (
                      <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    ) : job.status === 'completed' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <Cpu className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    )}

                    <span className="font-mono text-[11px] text-slate-200 truncate">
                      {job.resolvedNodeName || job.requestedNode}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 shrink-0">
                      {job.source}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {formatShortTime(refTime)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        job.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : job.status === 'queued'
                            ? 'bg-amber-500/15 text-amber-300'
                            : job.status === 'running' || job.status === 'analyzing' || job.status === 'probing_gpu'
                              ? 'bg-blue-500/20 text-blue-300'
                              : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {job.status}
                      {job.queuePosition ? ` #${job.queuePosition}` : ''}
                    </span>
                    {isActive && (
                      <button
                        type="button"
                        onClick={() => onCancelJob(job.id)}
                        className="p-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                        title={locale === 'zh' ? '取消任务' : 'Cancel'}
                      >
                        <Square className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Command Bar (Click to Expand / Collapse) */}
                <div
                  onClick={() => toggleExpand(job.id)}
                  className={`font-mono text-[11px] text-blue-200 bg-slate-950 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-slate-950/80 ${
                    isExpanded ? 'whitespace-pre-wrap break-all' : 'truncate'
                  }`}
                  title={locale === 'zh' ? '点击展开/收起命令详情 (右键可删除卡片)' : 'Click to expand/collapse (right-click to delete)'}
                >
                  $ {job.command}
                </div>

                {job.analysis && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                    <span>CPU {job.analysis.resourceEstimate.cpuCores}C</span>
                    <span>·</span>
                    <span>RAM {job.analysis.resourceEstimate.ramMB}MB</span>
                    <span>·</span>
                    <span>GPU {job.analysis.resourceEstimate.requiresGpu ? 'Yes' : 'No'}</span>
                    <span>·</span>
                    <span>{job.analysis.resourceEstimate.durationLabel}</span>
                    {job.exitCode !== undefined && job.exitCode !== null && (
                      <>
                        <span>·</span>
                        <span className="font-mono">exit {job.exitCode}</span>
                      </>
                    )}
                  </div>
                )}

                {/* Expanded Details: CWD, Bilingual Pi Report, Stdout/Stderr */}
                {isExpanded && (
                  <div className="space-y-2 pt-1 border-t border-slate-800/80">
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span className="font-mono truncate">
                        {job.cwd ? `cwd: ${job.cwd}` : `id: ${job.id}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => void navigator.clipboard.writeText(job.command)}
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Copy className="w-2.5 h-2.5" />
                        <span>{locale === 'zh' ? '复制命令' : 'Copy'}</span>
                      </button>
                    </div>

                    {(job.bilingualReportZh || job.bilingualReportEn) && (
                      <div className="text-[11px] text-slate-300 bg-slate-900/90 rounded-lg p-2 space-y-1 border border-slate-800 whitespace-pre-wrap max-h-48 overflow-y-auto">
                        {job.bilingualReportZh && <div>{job.bilingualReportZh}</div>}
                        {job.bilingualReportEn && (
                          <div className="text-slate-400">{job.bilingualReportEn}</div>
                        )}
                      </div>
                    )}

                    {(job.stdout || job.stderr) && (
                      <div className="rounded-lg border border-slate-800 bg-[#070b13] p-2 font-mono text-[10px] space-y-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-all">
                        {job.stdout && <div className="text-slate-200">{job.stdout}</div>}
                        {job.stderr && <div className="text-rose-300">{job.stderr}</div>}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-xl border border-slate-700 bg-[#111827] py-1 shadow-2xl text-xs text-slate-200"
        >
          <button
            type="button"
            onClick={() => {
              toggleExpand(contextMenu.job.id);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer flex items-center gap-2"
          >
            <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400" />
            <span>
              {expandedIds.has(contextMenu.job.id)
                ? locale === 'zh' ? '收起详情' : 'Collapse Details'
                : locale === 'zh' ? '展开详情' : 'Expand Details'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(contextMenu.job.command);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer flex items-center gap-2"
          >
            <Copy className="w-3.5 h-3.5 text-slate-400" />
            <span>{locale === 'zh' ? '复制命令' : 'Copy Command'}</span>
          </button>

          {isActiveJobStatus(contextMenu.job.status) && (
            <button
              type="button"
              onClick={() => {
                onCancelJob(contextMenu.job.id);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800 text-amber-300 cursor-pointer flex items-center gap-2"
            >
              <Square className="w-3.5 h-3.5" />
              <span>{locale === 'zh' ? '取消任务' : 'Cancel Job'}</span>
            </button>
          )}

          <div className="my-1 border-t border-slate-800" />

          <button
            type="button"
            onClick={() => {
              onDeleteJob(contextMenu.job.id);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-rose-500/15 text-rose-300 cursor-pointer flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{locale === 'zh' ? '删除此卡片' : 'Delete Card'}</span>
          </button>

          {finishedJobIds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onDeleteManyJobs(finishedJobIds);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-rose-500/15 text-rose-400 cursor-pointer flex items-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>
                {locale === 'zh'
                  ? `清理已结束卡片 (${finishedJobIds.length})`
                  : `Clear Finished (${finishedJobIds.length})`}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
