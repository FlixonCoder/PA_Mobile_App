/**
 * Biometric / PIN App Lock helpers (P1-3, AUTH-03).
 */
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

import { secureStorage } from '@/lib/secureStorage';

const LOCK_PIN_KEY = 'pilot.app_lock_pin_hash';
const LOCK_ENABLED_KEY = 'pilot.app_lock_enabled';
const LOCK_TIMEOUT_KEY = 'pilot.app_lock_timeout_min';
const DEFAULT_TIMEOUT_MINUTES = 2;

function hashPin(pin: string): string {
  // Lightweight salted FNV-1a digest for local 4-digit PIN verification inside SecureStore
  let hash = 2166136261;
  const salted = `pilot-pin:${pin}`;
  for (let i = 0; i < salted.length; i += 1) {
    hash ^= salted.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export async function getLocalLockConfig(): Promise<{
  enabled: boolean;
  timeoutMinutes: number;
  hasPin: boolean;
}> {
  const [enabledRaw, timeoutRaw, pinHash] = await Promise.all([
    secureStorage.getItem(LOCK_ENABLED_KEY),
    secureStorage.getItem(LOCK_TIMEOUT_KEY),
    secureStorage.getItem(LOCK_PIN_KEY),
  ]);
  const parsedTimeout = timeoutRaw !== null ? Number.parseInt(timeoutRaw, 10) : DEFAULT_TIMEOUT_MINUTES;
  return {
    enabled: enabledRaw === 'true',
    timeoutMinutes: Number.isFinite(parsedTimeout) ? parsedTimeout : DEFAULT_TIMEOUT_MINUTES,
    hasPin: Boolean(pinHash),
  };
}

export async function setLocalLockEnabled(enabled: boolean): Promise<void> {
  await secureStorage.setItem(LOCK_ENABLED_KEY, enabled ? 'true' : 'false');
}

export async function setLocalLockTimeout(minutes: number): Promise<void> {
  await secureStorage.setItem(LOCK_TIMEOUT_KEY, String(minutes));
}

export async function saveAppLockPin(pin: string): Promise<void> {
  if (!/^\d{4}$/.test(pin)) {
    throw new Error('PIN must be exactly 4 digits.');
  }
  await secureStorage.setItem(LOCK_PIN_KEY, hashPin(pin));
}

export async function clearAppLockPin(): Promise<void> {
  await secureStorage.removeItem(LOCK_PIN_KEY);
}

export async function verifyAppLockPin(pin: string): Promise<boolean> {
  const stored = await secureStorage.getItem(LOCK_PIN_KEY);
  if (!stored) return false;
  return stored === hashPin(pin);
}

export async function canUseBiometrics(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const enrolled = await LocalAuthentication.isEnrolledAsync();
    return hasHardware && enrolled;
  } catch {
    return false;
  }
}

export async function promptBiometricUnlock(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Unlock Pilot',
      fallbackLabel: 'Use passcode',
      disableDeviceFallback: false,
    });
    return result.success;
  } catch {
    return false;
  }
}
