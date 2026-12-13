import type { Client } from 'ssh2';
import { connectSshClient, execOnClient, type SshTargetConnectionInput } from './osProbe';

export async function verifySudoOnClient(
  client: Client,
  sudoPassword: string
): Promise<{ valid: boolean; passwordless: boolean; error?: string }> {
  // Check passwordless sudo first
  try {
    const noPass = await execOnClient(client, 'sudo -n id -u 2>/dev/null', { timeoutMs: 5000 });
    if (noPass.exitCode === 0 && noPass.stdout.trim() === '0') {
      return { valid: true, passwordless: true };
    }
  } catch {
    // Proceed to password verification
  }

  if (!sudoPassword) {
    return { valid: false, passwordless: false, error: 'Sudo password is required' };
  }

  // Safely pipe password over stdin without exposing it in remote command string / ps aux
  const res = await execOnClient(client, "sudo -S -k -p '' id -u", {
    stdin: `${sudoPassword}\n`,
    timeoutMs: 8000
  });

  if (res.exitCode === 0 && res.stdout.trim() === '0') {
    return { valid: true, passwordless: false };
  }

  return {
    valid: false,
    passwordless: false,
    error: res.stderr.trim() || `sudo exited with code ${res.exitCode}`
  };
}

export async function verifySudoCredentials(
  input: SshTargetConnectionInput,
  sudoPassword: string
): Promise<{ valid: boolean; passwordless: boolean; error?: string }> {
  const client = await connectSshClient(input);
  try {
    return await verifySudoOnClient(client, sudoPassword);
  } finally {
    client.end();
  }
}

export async function execWithSudo(
  client: Client,
  sudoPassword: string,
  command: string,
  timeoutMs = 30_000
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  // Check if passwordless works
  const check = await execOnClient(client, 'sudo -n true 2>/dev/null', { timeoutMs: 4000 });
  if (check.exitCode === 0) {
    return execOnClient(client, `sudo -n ${command}`, { timeoutMs });
  }
  return execOnClient(client, `sudo -S -k -p '' ${command}`, {
    stdin: `${sudoPassword}\n`,
    timeoutMs
  });
}
