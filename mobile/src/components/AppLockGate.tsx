import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  canUseBiometrics,
  getLocalLockConfig,
  promptBiometricUnlock,
  verifyAppLockPin,
} from '@/lib/lock';
import { useUIStore } from '@/store/ui';
import { colors, radius } from '@/theme/tokens';

interface AppLockGateProps {
  enabledForSession: boolean;
}

export function AppLockGate({ enabledForSession }: AppLockGateProps) {
  const queryClient = useQueryClient();
  const isLocked = useUIStore((s) => s.isLocked);
  const setLocked = useUIStore((s) => s.setLocked);

  const [pinInput, setPinInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [biometricsReady, setBiometricsReady] = useState(false);
  const [hasPin, setHasPin] = useState(false);

  const backgroundedAtRef = useRef<number | null>(null);
  const appStateRef = useRef<string>(AppState.currentState ?? 'active');
  const coldCheckedRef = useRef(false);

  useEffect(() => {
    if (!enabledForSession) {
      setLocked(false);
      return;
    }

    if (!coldCheckedRef.current) {
      coldCheckedRef.current = true;
      void (async () => {
        const cfg = await getLocalLockConfig();
        setHasPin(cfg.hasPin);
        const bio = await canUseBiometrics();
        setBiometricsReady(bio);
        if (cfg.enabled) {
          queryClient.clear();
          setLocked(true);
        }
      })();
    }
  }, [enabledForSession, queryClient, setLocked]);

  useEffect(() => {
    if (!enabledForSession) return undefined;

    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (prevState === 'active' && nextState !== 'active') {
        backgroundedAtRef.current = Date.now();
      } else if (prevState !== 'active' && nextState === 'active') {
        const leftAt = backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        void (async () => {
          const cfg = await getLocalLockConfig();
          setHasPin(cfg.hasPin);
          setBiometricsReady(await canUseBiometrics());
          if (!cfg.enabled) return;
          const elapsedMin = leftAt ? (Date.now() - leftAt) / 60_000 : 0;
          if (elapsedMin >= cfg.timeoutMinutes) {
            queryClient.clear();
            setPinInput('');
            setErrorMsg(null);
            setLocked(true);
          }
        })();
      }
    });

    return () => sub.remove();
  }, [enabledForSession, queryClient, setLocked]);

  async function handleBiometric() {
    setErrorMsg(null);
    const ok = await promptBiometricUnlock();
    if (ok) {
      setPinInput('');
      setLocked(false);
    } else {
      setErrorMsg('Biometric unlock failed or cancelled.');
    }
  }

  async function handlePinSubmit() {
    setErrorMsg(null);
    const ok = await verifyAppLockPin(pinInput.trim());
    if (ok) {
      setPinInput('');
      setLocked(false);
    } else {
      setPinInput('');
      setErrorMsg('Incorrect PIN.');
    }
  }

  if (!enabledForSession || !isLocked) {
    return null;
  }

  return (
    <View style={styles.overlay}>
      <View style={styles.card}>
        <Text style={styles.brand}>PILOT LOCKED</Text>
        <Text style={styles.title}>Unlock Assistant</Text>
        <Text style={styles.subtitle}>
          Session protected. Unlock with biometrics or your 4-digit PIN.
        </Text>

        {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

        {hasPin ? (
          <View style={styles.pinBox}>
            <TextInput
              style={styles.pinInput}
              value={pinInput}
              onChangeText={setPinInput}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={4}
              placeholder="••••"
              placeholderTextColor="#6B7280"
              onSubmitEditing={() => void handlePinSubmit()}
            />
            <Pressable style={styles.primaryBtn} onPress={() => void handlePinSubmit()}>
              <Text style={styles.primaryBtnText}>Unlock with PIN</Text>
            </Pressable>
          </View>
        ) : null}

        {biometricsReady ? (
          <Pressable style={styles.secondaryBtn} onPress={() => void handleBiometric()}>
            <Text style={styles.secondaryBtnText}>Use Biometrics / Device Passcode</Text>
          </Pressable>
        ) : null}

        {!hasPin && !biometricsReady ? (
          <Pressable style={styles.primaryBtn} onPress={() => setLocked(false)}>
            <Text style={styles.primaryBtnText}>Continue (no PIN/biometric enrolled)</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.bg,
    zIndex: 999,
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 24,
    gap: 12,
  },
  brand: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.8,
  },
  title: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  pinBox: {
    gap: 10,
    marginTop: 4,
  },
  pinInput: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 22,
    letterSpacing: 10,
    textAlign: 'center',
    paddingVertical: 12,
  },
  primaryBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: colors.ctaText,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
