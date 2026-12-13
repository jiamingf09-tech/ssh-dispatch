import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';

export interface TotpSetupBundle {
  secretBase32: string;
  otpauthUri: string;
  qrDataUrl: string;
}

export async function generateTotpSetup(accountLabel = 'MasterVault'): Promise<TotpSetupBundle> {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: 'SSH-Dispatch',
    label: accountLabel,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret
  });
  const otpauthUri = totp.toString();
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    margin: 1,
    width: 220,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  return {
    secretBase32: secret.base32,
    otpauthUri,
    qrDataUrl
  };
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  lastVerifiedStep = -1
): { valid: boolean; step: number; reason?: string } {
  const cleaned = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) {
    return { valid: false, step: -1, reason: 'Invalid 6-digit format' };
  }

  const totp = new OTPAuth.TOTP({
    issuer: 'SSH-Dispatch',
    label: 'MasterVault',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32)
  });

  const delta = totp.validate({ token: cleaned, window: 1 });
  if (delta === null) {
    return { valid: false, step: -1, reason: 'Invalid or expired TOTP code' };
  }

  const currentPeriod = Math.floor(Date.now() / 1000 / 30) + delta;
  if (currentPeriod <= lastVerifiedStep) {
    return { valid: false, step: currentPeriod, reason: 'TOTP code already consumed' };
  }

  return { valid: true, step: currentPeriod };
}

export function generateCurrentTotpCode(secretBase32: string): string {
  const totp = new OTPAuth.TOTP({
    issuer: 'SSH-Dispatch',
    label: 'MasterVault',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32)
  });
  return totp.generate();
}
