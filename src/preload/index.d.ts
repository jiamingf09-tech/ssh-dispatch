import type { SshDispatchBridge } from './index';

declare global {
  interface Window {
    sshDispatch: SshDispatchBridge;
  }
}

export {};
