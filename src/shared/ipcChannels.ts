export const IPC = {
  // Vault & Auth
  VAULT_STATUS: 'vault:status',
  VAULT_INIT: 'vault:init',
  VAULT_UNLOCK_PASSWORD: 'vault:unlockPassword',
  VAULT_UNLOCK_RECOVERY: 'vault:unlockRecovery',
  VAULT_UNLOCK_TOTP: 'vault:unlockTotp',
  VAULT_START_PASSKEY_UNLOCK: 'vault:startPasskeyUnlock',
  VAULT_LOCK: 'vault:lock',
  VAULT_TOUCH_ACTIVITY: 'vault:touchActivity',
  VAULT_SET_LOCK_POLICY: 'vault:setLockPolicy',

  // Vault Admin Gate (Settings -> Insurance Box / 保险箱)
  VAULT_OPEN_ADMIN: 'vault:openAdmin',
  VAULT_CLOSE_ADMIN: 'vault:closeAdmin',
  VAULT_GET_HOST_SUDO: 'vault:getHostSudo',
  VAULT_UPDATE_HOST_SUDO: 'vault:updateHostSudo',
  VAULT_RESET_PASSWORD: 'vault:resetPassword',
  VAULT_LIST_PASSKEYS: 'vault:listPasskeys',
  VAULT_ADD_PASSKEY: 'vault:addPasskey',
  VAULT_REPLACE_PASSKEY: 'vault:replacePasskey',
  VAULT_REMOVE_PASSKEY: 'vault:removePasskey',
  VAULT_SETUP_TOTP: 'vault:setupTotp',
  VAULT_ENABLE_TOTP: 'vault:enableTotp',
  VAULT_DISABLE_TOTP: 'vault:disableTotp',
  VAULT_OPEN_TOTP_1PASSWORD: 'vault:openTotp1Password',
  VAULT_REGENERATE_RECOVERY: 'vault:regenerateRecovery',
  VAULT_GET_AGENT_TOKEN: 'vault:getAgentToken',
  VAULT_ROTATE_AGENT_TOKEN: 'vault:rotateAgentToken',

  // Hosts & SSH
  HOSTS_LIST: 'hosts:list',
  HOSTS_PROBE: 'hosts:probe',
  HOSTS_VERIFY_SUDO: 'hosts:verifySudo',
  HOSTS_ADD: 'hosts:add',
  HOSTS_REMOVE: 'hosts:remove',
  HOSTS_CONNECT: 'hosts:connect',
  HOSTS_DISCONNECT: 'hosts:disconnect',
  HOSTS_RECONNECT: 'hosts:reconnect',
  HOSTS_SET_SMART_INTERCEPT: 'hosts:setSmartIntercept',
  HOSTS_STATUS_LIST: 'hosts:statusList',
  HOSTS_CHECK_SYSTEM_SSH: 'hosts:checkSystemSsh',
  HOSTS_ACK_SYSTEM_SSH: 'hosts:ackSystemSsh',
  HOSTS_IMPORT_SYSTEM_SSH: 'hosts:importSystemSsh',

  // Terminal & btop PTY
  TERM_WRITE: 'term:write',
  TERM_RESIZE: 'term:resize',
  TERM_SUBMIT_COMMAND: 'term:submitCommand',
  BTOP_RESIZE: 'btop:resize',
  BTOP_RESTART: 'btop:restart',

  // AI Providers & Pi Agent
  LLM_LIST_PROVIDERS: 'llm:listProviders',
  LLM_SAVE_PROVIDER: 'llm:saveProvider',
  LLM_PROBE_MODELS: 'llm:probeModels',
  LLM_SET_ACTIVE_PROVIDER: 'llm:setActiveProvider',
  LLM_GET_ACTIVE_PROVIDER: 'llm:getActiveProvider',

  // Scheduler & Jobs
  JOBS_LIST: 'jobs:list',
  JOBS_CANCEL: 'jobs:cancel',
  JOBS_DELETE: 'jobs:delete',
  JOBS_SUBMIT: 'jobs:submit',

  // External Interfaces
  INTERFACES_STATUS: 'interfaces:status',
  INTERFACES_UPDATE_SSH_PROXY: 'interfaces:updateSshProxy',
  INTERFACES_LIST_SSH_KEYS: 'interfaces:listSshKeys',
  INTERFACES_ADD_SSH_KEY: 'interfaces:addSshKey',
  INTERFACES_REMOVE_SSH_KEY: 'interfaces:removeSshKey',
  INTERFACES_IMPORT_LOCAL_SSH_KEYS: 'interfaces:importLocalSshKeys',
  INTERFACES_OPEN_EXTERNAL: 'interfaces:openExternal',

  // Main -> Renderer push events
  EVT_VAULT_STATUS: 'evt:vaultStatus',
  EVT_ADMIN_TOKEN: 'evt:adminToken',
  EVT_PASSKEY_CEREMONY_DONE: 'evt:passkeyCeremonyDone',
  EVT_HOST_STATUS: 'evt:hostStatus',
  EVT_TELEMETRY: 'evt:telemetry',
  EVT_TERM_DATA: 'evt:termData',
  EVT_BTOP_DATA: 'evt:btopData',
  EVT_JOB_UPDATE: 'evt:jobUpdate',
  EVT_JOB_DELETED: 'evt:jobDeleted',
  EVT_ALERT: 'evt:alert'
} as const;
