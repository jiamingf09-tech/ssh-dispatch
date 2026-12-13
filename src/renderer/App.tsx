import React, { useEffect, useRef, useState } from 'react';
import type {
  ExternalInterfaceStatus,
  HostConnectionStatus,
  LlmProviderType,
  Locale,
  NodeTelemetry,
  PublicHostInfo,
  ScheduledJob,
  SystemSshCheckResult,
  VaultStatus
} from '../shared/types';
import { LockScreen } from './components/LockScreen';
import { TopBar } from './components/TopBar';
import { TerminalGrid } from './components/TerminalGrid';
import { AddHostModal } from './components/AddHostModal';
import { SystemSshImportModal } from './components/SystemSshImportModal';
import { SchedulerDrawer } from './components/SchedulerDrawer';
import { SettingsModal } from './components/settings/SettingsModal';

interface AlertToast {
  id: string;
  level: 'info' | 'warn' | 'error';
  messageZh: string;
  messageEn: string;
}

export default function App() {
  const [locale, setLocale] = useState<Locale>('zh');
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [hosts, setHosts] = useState<PublicHostInfo[]>([]);
  const [statuses, setStatuses] = useState<Record<string, HostConnectionStatus>>({});
  const [telemetries, setTelemetries] = useState<Record<string, NodeTelemetry>>({});
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [activeLlmProvider, setActiveLlmProvider] = useState<LlmProviderType>('deepseek');
  const [interfaceStatus, setInterfaceStatus] = useState<ExternalInterfaceStatus | null>(null);

  const [addHostOpen, setAddHostOpen] = useState(false);
  const [systemSshImportState, setSystemSshImportState] = useState<{
    check: SystemSshCheckResult;
    mode: 'first_time' | 'new_added' | 'manual';
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [schedulerOpen, setSchedulerOpen] = useState(false);
  const [toasts, setToasts] = useState<AlertToast[]>([]);

  const lastActivityPingRef = useRef(0);

  const loadUnlockedState = async () => {
    const [hostList, statusList, jobList, activeLlm, iface, sysSsh] = await Promise.all([
      window.sshDispatch.listHosts(),
      window.sshDispatch.listHostStatuses(),
      window.sshDispatch.listJobs(),
      window.sshDispatch.getActiveLlmProvider(),
      window.sshDispatch.getInterfaceStatus(),
      window.sshDispatch.checkSystemSshConfig()
    ]);
    setHosts(hostList);
    const stMap: Record<string, HostConnectionStatus> = {};
    for (const s of statusList) stMap[s.hostId] = s;
    setStatuses(stMap);
    setJobs(jobList);
    setActiveLlmProvider(activeLlm);
    setInterfaceStatus(iface);
    if (sysSsh.shouldAutoPrompt && sysSsh.promptReason !== 'none') {
      setSystemSshImportState({ check: sysSsh, mode: sysSsh.promptReason });
    }
  };

  useEffect(() => {
    void window.sshDispatch.getVaultStatus().then((st) => {
      setVaultStatus(st);
      if (st.unlocked) {
        void loadUnlockedState();
      }
    });

    const unsubs = [
      window.sshDispatch.onVaultStatus((st) => {
        setVaultStatus(st);
        if (st.unlocked) {
          void loadUnlockedState();
        } else {
          setHosts([]);
          setStatuses({});
          setTelemetries({});
          setAddHostOpen(false);
          setSystemSshImportState(null);
          setSettingsOpen(false);
          setSchedulerOpen(false);
        }
      }),
      window.sshDispatch.onHostStatus((st) => {
        setStatuses((prev) => ({ ...prev, [st.hostId]: st }));
        if (st.state === 'disconnected') {
          setTelemetries((prev) => {
            if (!(st.hostId in prev)) return prev;
            const next = { ...prev };
            delete next[st.hostId];
            return next;
          });
        }
      }),
      window.sshDispatch.onTelemetry((tel) => {
        setTelemetries((prev) => ({ ...prev, [tel.hostId]: tel }));
      }),
      window.sshDispatch.onJobUpdate((job) => {
        setJobs((prev) => {
          const idx = prev.findIndex((j) => j.id === job.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = job;
            return copy;
          }
          return [job, ...prev];
        });
      }),
      window.sshDispatch.onJobDeleted((jobId) => {
        setJobs((prev) => prev.filter((j) => j.id !== jobId));
      }),
      window.sshDispatch.onAlert((alert) => {
        const id = `${Date.now()}-${Math.random()}`;
        setToasts((prev) => [...prev.slice(-3), { id, ...alert }]);
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, 7000);
      })
    ];

    return () => {
      for (const u of unsubs) u();
    };
  }, []);

  // Track user activity for idle auto-lock + Cmd+Shift+L quick lock
  useEffect(() => {
    const ping = () => {
      const now = Date.now();
      if (vaultStatus?.unlocked && now - lastActivityPingRef.current > 10_000) {
        lastActivityPingRef.current = now;
        void window.sshDispatch.touchActivity();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      ping();
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        void window.sshDispatch.lockVault();
      }
    };
    window.addEventListener('mousedown', ping);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', ping);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [vaultStatus?.unlocked]);

  if (!vaultStatus) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#090d16] text-xs text-slate-400">
        Loading SSH-Dispatch...
      </div>
    );
  }

  if (!vaultStatus.unlocked) {
    return (
      <LockScreen
        vaultStatus={vaultStatus}
        locale={locale}
        onLocaleChange={setLocale}
        onUnlocked={(st) => {
          setVaultStatus(st);
          void loadUnlockedState();
        }}
      />
    );
  }

  const connectedCount = Object.values(statuses).filter((s) => s.state === 'connected').length;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090d16] text-slate-100 overflow-hidden">
      <TopBar
        locale={locale}
        onToggleLocale={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}
        hostCount={hosts.length}
        connectedCount={connectedCount}
        jobs={jobs}
        activeLlmProvider={activeLlmProvider}
        interfaceStatus={interfaceStatus}
        onAddServer={() => setAddHostOpen(true)}
        onToggleScheduler={() => setSchedulerOpen((v) => !v)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLockApp={() => void window.sshDispatch.lockVault()}
      />

      <div className="flex-1 flex min-h-0 min-w-0">
        <TerminalGrid
          hosts={hosts}
          statuses={statuses}
          telemetries={telemetries}
          locale={locale}
          onAddServer={() => setAddHostOpen(true)}
          onRemoveHost={(hostId) => {
            void window.sshDispatch.removeHost(hostId).then(setHosts);
          }}
          onDisconnect={(hostId) => {
            void window.sshDispatch.disconnectHost(hostId).then((st) => {
              if (st) {
                setStatuses((prev) => ({ ...prev, [hostId]: st }));
              }
              setTelemetries((prev) => {
                if (!(hostId in prev)) return prev;
                const next = { ...prev };
                delete next[hostId];
                return next;
              });
            });
          }}
          onConnect={(hostId) => {
            void window.sshDispatch.connectHost(hostId);
          }}
          onReconnect={(hostId) => {
            void window.sshDispatch.reconnectHost(hostId);
          }}
          onRestartBtop={(hostId) => {
            void window.sshDispatch.restartBtop(hostId);
          }}
          onToggleSmartIntercept={(hostId, enabled) => {
            void window.sshDispatch.setSmartIntercept(hostId, enabled).then((updated) => {
              setHosts((prev) => prev.map((h) => (h.id === hostId ? updated : h)));
            });
          }}
        />

        {schedulerOpen && (
          <SchedulerDrawer
            locale={locale}
            hosts={hosts}
            jobs={jobs}
            onClose={() => setSchedulerOpen(false)}
            onCancelJob={(id) => void window.sshDispatch.cancelJob(id)}
            onDeleteJob={(id) => void window.sshDispatch.deleteJob(id)}
            onDeleteManyJobs={(ids) => {
              for (const id of ids) {
                void window.sshDispatch.deleteJob(id);
              }
            }}
            onSubmitJob={(node, command) => {
              void window.sshDispatch.submitJob({ node, command });
            }}
          />
        )}
      </div>

      {addHostOpen && (
        <AddHostModal
          locale={locale}
          onClose={() => setAddHostOpen(false)}
          onHostMounted={(host) => {
            setHosts((prev) => [...prev, host]);
          }}
          onOpenSystemSshImport={(check, mode) => {
            setSystemSshImportState({ check, mode });
          }}
        />
      )}

      {systemSshImportState && (
        <SystemSshImportModal
          locale={locale}
          checkResult={systemSshImportState.check}
          mode={systemSshImportState.mode}
          onClose={() => setSystemSshImportState(null)}
          onHostsImported={(imported) => {
            setHosts((prev) => {
              const existingIds = new Set(prev.map((h) => h.id));
              return [...prev, ...imported.filter((h) => !existingIds.has(h.id))];
            });
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          locale={locale}
          vaultStatus={vaultStatus}
          hosts={hosts}
          activeLlmProvider={activeLlmProvider}
          onActiveLlmProviderChanged={setActiveLlmProvider}
          onVaultUpdated={setVaultStatus}
          onClose={() => {
            setSettingsOpen(false);
            void window.sshDispatch.getInterfaceStatus().then(setInterfaceStatus);
          }}
        />
      )}

      {/* Bilingual Toast Alerts */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-md">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl border px-3.5 py-2.5 shadow-xl text-xs space-y-0.5 ${
                t.level === 'error'
                  ? 'border-rose-500/50 bg-rose-950/95 text-rose-100'
                  : t.level === 'warn'
                    ? 'border-amber-500/50 bg-amber-950/95 text-amber-100'
                    : 'border-blue-500/40 bg-slate-900/95 text-slate-100'
              }`}
            >
              <div>{locale === 'zh' ? t.messageZh : t.messageEn}</div>
              <div className="text-[11px] opacity-75">
                {locale === 'zh' ? t.messageEn : t.messageZh}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
