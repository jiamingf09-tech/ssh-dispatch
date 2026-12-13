import type { Locale } from './types';

export function formatNonLinuxWarning(detectedOs: string): {
  warningZh: string;
  warningEn: string;
} {
  return {
    warningZh: `警告：目标服务器系统为 "${detectedOs}"，不是 Linux。SSH-Dispatch 仅支持挂入 Linux 服务器，已拒绝连接并取消挂入。`,
    warningEn: `Warning: Target server OS is "${detectedOs}", which is not Linux. SSH-Dispatch only mounts Linux servers; connection refused and host not mounted.`
  };
}

export function formatGpuMismatchReport(params: {
  errored: boolean;
  hostName: string;
  command: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  runtimeStatusZh?: string;
  runtimeStatusEn?: string;
}): {
  reportZh: string;
  reportEn: string;
  combined: string;
} {
  const captured = [params.stderr?.trim(), params.stdout?.trim()].filter(Boolean).join('\n').trim();
  if (params.errored) {
    const errText = captured || `Exit code ${params.exitCode ?? 'non-zero'}`;
    const reportZh =
      `【GPU 硬件不匹配告警】目标服务器 (${params.hostName}) 无可用 GPU，但分析表明命令 \`${params.command}\` 需要或可能依赖 GPU。` +
      `服务器执行报错已捕获（退出码 ${params.exitCode ?? '非0'}），报错内容为：\n${errText}`;
    const reportEn =
      `[GPU Hardware Mismatch] Target server (${params.hostName}) has no available GPU, while command \`${params.command}\` requires or likely depends on a GPU. ` +
      `The server exited with an error (exit code ${params.exitCode ?? 'non-zero'}):\n${errText}`;
    return {
      reportZh,
      reportEn,
      combined: `${reportZh}\n\n${reportEn}`
    };
  }

  const statusZh = params.runtimeStatusZh || '进程仍在静默运行或异常吞掉 GPU 报错';
  const statusEn =
    params.runtimeStatusEn || 'Process kept running silently or swallowed GPU absence without failing';
  const outDisplay = captured || '（无标准输出/错误输出 / no stdout/stderr output）';
  const reportZh =
    `【GPU 缺失静默异常拦截 — 任务已强制终止】目标服务器 (${params.hostName}) 无 GPU，但该命令 (\`${params.command}\`) 可能需要 GPU。` +
    `服务器未报错（可能静默吞掉异常或回退至低速执行），调度器已终止任务。命令运行状况：${statusZh}；捕获输出：\n${outDisplay}`;
  const reportEn =
    `[Missing-GPU Silent Fallback Terminated] Target server (${params.hostName}) has no GPU, while command \`${params.command}\` likely requires a GPU. ` +
    `The server did not report an error (silently swallowed or fell back without failing), so SSH-Dispatch terminated the task. Observed runtime status: ${statusEn}; Captured output:\n${outDisplay}`;
  return {
    reportZh,
    reportEn,
    combined: `${reportZh}\n\n${reportEn}`
  };
}

export const UI_TEXT: Record<Locale, Record<string, string>> = {
  zh: {
    appName: 'SSH-Dispatch 智能调度器',
    lockApp: '锁定软件',
    addServer: '挂载 Linux 服务器',
    settings: '设置与保险箱',
    schedulerQueue: 'Pi Slurm 调度队列',
    activeNodes: '在线节点',
    noNodesTitle: '尚未挂载任何 Linux SSH 服务器',
    noNodesDesc: '点击右上角“挂载 Linux 服务器”接入一台或多台 Linux 主机，系统将自动验证 OS、加密保存 sudo 密码并在右侧离线部署 btop 实时监控。',
    unlockTitle: '解锁 SSH-Dispatch',
    setupTitle: '初始化加密保险箱',
    masterPassword: '主密钥密码',
    confirmPassword: '确认主密钥密码',
    unlockBtn: '解锁进入',
    unlockPasskey: '使用 1Password Passkey 解锁',
    unlockTotp: '使用 6 位滚动验证码 (TOTP)',
    unlockRecovery: '使用恢复密钥恢复',
    enterTotp: '输入 6 位 TOTP 验证码',
    enterRecovery: '输入恢复密钥 (SSHD-...)',
    smartInterceptOn: 'Pi 智能调度拦截: 开启',
    smartInterceptOff: '纯直连 PTY: 开启',
    clearTerminal: '清空终端',
    reconnect: '立即重连',
    restartBtop: '重启 btop',
    disconnect: '断开',
    connect: '连接',
    collapseNode: '折叠隐藏',
    expandNode: '展开',
    expandAllNodes: '展开全部',
    collapsedNodes: '已折叠服务器',
    deleteServerTitle: '确认彻底删除服务器？',
    deleteServerWarn:
      '此操作将断开 SSH 连接，并从本地加密保险箱中彻底删除该服务器配置及已保存的 sudo 密码。如果只是想暂时停止连接，请点击“仅断开连接”或使用折叠隐藏功能。',
    disconnectOnly: '仅断开连接',
    confirmDelete: '确认删除',
    cancel: '取消'
  },
  en: {
    appName: 'SSH-Dispatch Scheduler',
    lockApp: 'Lock App',
    addServer: 'Mount Linux Server',
    settings: 'Settings & Vault',
    schedulerQueue: 'Pi Slurm Queue',
    activeNodes: 'Active Nodes',
    noNodesTitle: 'No Linux SSH Servers Mounted',
    noNodesDesc: 'Click "Mount Linux Server" to add one or more Linux hosts. Non-Linux hosts are rejected, sudo credentials are encrypted locally, and offline btop is auto-provisioned on the right pane.',
    unlockTitle: 'Unlock SSH-Dispatch',
    setupTitle: 'Initialize Encrypted Vault',
    masterPassword: 'Master Password',
    confirmPassword: 'Confirm Master Password',
    unlockBtn: 'Unlock',
    unlockPasskey: 'Unlock with 1Password Passkey',
    unlockTotp: 'Unlock with 6-Digit TOTP',
    unlockRecovery: 'Recover with Recovery Key',
    enterTotp: 'Enter 6-digit TOTP code',
    enterRecovery: 'Enter Recovery Key (SSHD-...)',
    smartInterceptOn: 'Pi Smart Intercept: ON',
    smartInterceptOff: 'Direct PTY: ON',
    clearTerminal: 'Clear Terminal',
    reconnect: 'Reconnect',
    restartBtop: 'Restart btop',
    disconnect: 'Disconnect',
    connect: 'Connect',
    collapseNode: 'Collapse',
    expandNode: 'Expand',
    expandAllNodes: 'Expand All',
    collapsedNodes: 'Collapsed Servers',
    deleteServerTitle: 'Delete Server Permanently?',
    deleteServerWarn:
      'This will disconnect the SSH session and permanently remove this server and its encrypted sudo password from the local Vault. To pause without deleting credentials, use Disconnect Only or Collapse instead.',
    disconnectOnly: 'Disconnect Only',
    confirmDelete: 'Delete',
    cancel: 'Cancel'
  }
};
