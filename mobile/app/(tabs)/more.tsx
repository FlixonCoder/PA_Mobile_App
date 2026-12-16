import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { fetchMe, isBackendConfigured, pingHealth } from '@/api/backend';
import { supabase } from '@/api/supabase';
import { useUIStore } from '@/store/ui';

export default function MoreScreen() {
  const [email, setEmail] = useState<string>('Unknown');
  const [probeResult, setProbeResult] = useState<string>('Not checked');
  const setBackendStatus = useUIStore((s) => s.setBackendStatus);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data.user?.email) {
        setEmail(data.user.email);
      }
    });
  }, []);

  async function handleProbeBackend() {
    if (!isBackendConfigured) {
      setProbeResult('EXPO_PUBLIC_API_BASE_URL not configured.');
      setBackendStatus('offline');
      return;
    }
    setProbeResult('Pinging /health and /v1/me...');
    setBackendStatus('warming');
    try {
      const health = await pingHealth();
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (token) {
        const me = await fetchMe(token);
        setProbeResult(`OK v${health.version} · verified ${me.user_id.slice(0, 8)}...`);
      } else {
        setProbeResult(`OK v${health.version} (no active token)`);
      }
      setBackendStatus('online');
    } catch (err) {
      setBackendStatus('offline');
      setProbeResult(err instanceof Error ? err.message : 'Backend unreachable');
    }
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
  }

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.sectionLabel}>Account</Text>
        <Text style={styles.value}>{email}</Text>

        <Text style={[styles.sectionLabel, styles.spaced]}>Backend Connection</Text>
        <Text style={styles.value}>{probeResult}</Text>

        <Pressable style={styles.secondaryBtn} onPress={handleProbeBackend}>
          <Text style={styles.secondaryBtnText}>Verify Backend & JWT</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>Coming in later phases</Text>
        <Text style={styles.copy}>Mail digest · News · Memory · Usage · Settings</Text>
      </View>

      <Pressable style={styles.signOutBtn} onPress={handleSignOut}>
        <Text style={styles.signOutText}>Sign Out</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
    padding: 16,
    gap: 16,
  },
  card: {
    backgroundColor: '#131722',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#1F2636',
    padding: 16,
  },
  sectionLabel: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  spaced: {
    marginTop: 14,
  },
  value: {
    color: '#F3F4F6',
    fontSize: 15,
    marginTop: 4,
  },
  copy: {
    color: '#9CA3AF',
    fontSize: 14,
    marginTop: 6,
  },
  secondaryBtn: {
    marginTop: 14,
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: '#93C5FD',
    fontSize: 14,
    fontWeight: '600',
  },
  signOutBtn: {
    backgroundColor: '#2D1619',
    borderColor: '#7F1D1D',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  signOutText: {
    color: '#FCA5A5',
    fontSize: 15,
    fontWeight: '700',
  },
});
