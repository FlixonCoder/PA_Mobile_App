import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { fetchMe, isBackendConfigured, pingHealth } from '@/api/backend';
import { BriefingKind, generateBriefing } from '@/api/briefing';
import { CHAT_MESSAGES_KEY } from '@/api/queries/chat';
import { supabase } from '@/api/supabase';
import { clearPersistedQueryCache } from '@/lib/queryPersistence';
import { useUIStore } from '@/store/ui';

export default function MoreScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string>('Unknown');
  const [probeResult, setProbeResult] = useState<string>('Not checked');
  const [runningBrief, setRunningBrief] = useState<BriefingKind | null>(null);
  const setBackendStatus = useUIStore((s) => s.setBackendStatus);
  const showToast = useUIStore((s) => s.showToast);

  useEffect(() => {
    void supabase.auth.getUser().then(({ data }) => {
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
    queryClient.clear();
    await clearPersistedQueryCache();
    await supabase.auth.signOut();
  }

  async function handleGenerateBriefing(kind: BriefingKind) {
    if (runningBrief) return;
    setRunningBrief(kind);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      await generateBriefing(token, kind, true);
      void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
      showToast({ message: `${kind} briefing posted to Chat` });
      router.push('/(tabs)/chat');
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Briefing failed' });
    } finally {
      setRunningBrief(null);
    }
  }

  return (
    <View style={styles.container}>
      <Pressable style={styles.navCard} onPress={() => router.push('/settings')}>
        <View>
          <Text style={styles.navTitle}>Settings</Text>
          <Text style={styles.navSub}>
            Profile, timezone, quiet hours, App Lock, Trash, sessions
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <Pressable style={styles.navCard} onPress={() => router.push('/usage')}>
        <View>
          <Text style={styles.navTitle}>LLM Usage</Text>
          <Text style={styles.navSub}>
            Today's tokens per tier and Groq key pool status
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <Pressable style={styles.navCard} onPress={() => router.push('/memory')}>
        <View>
          <Text style={styles.navTitle}>Memory Facts</Text>
          <Text style={styles.navSub}>
            Search, pin, edit, and delete remembered facts
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <Pressable style={styles.navCard} onPress={() => router.push('/mail')}>
        <View>
          <Text style={styles.navTitle}>Mail Digest</Text>
          <Text style={styles.navSub}>
            Read-only email digests, deadlines & email-derived proposals
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <Pressable style={styles.navCard} onPress={() => router.push('/news')}>
        <View>
          <Text style={styles.navTitle}>News Digest</Text>
          <Text style={styles.navSub}>
            Topic-ranked headlines, source health & short summaries
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>Account</Text>
        <Text style={styles.value}>{email}</Text>

        <Text style={[styles.sectionLabel, styles.spaced]}>Backend Connection</Text>
        <Text style={styles.value}>{probeResult}</Text>

        <Pressable style={styles.secondaryBtn} onPress={() => void handleProbeBackend()}>
          <Text style={styles.secondaryBtnText}>Verify Backend & JWT</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>On-Demand Briefings</Text>
        <View style={styles.briefRow}>
          {(['morning', 'evening', 'weekly'] as BriefingKind[]).map((kind) => (
            <Pressable
              key={kind}
              style={[styles.secondaryBtn, styles.briefBtn]}
              onPress={() => void handleGenerateBriefing(kind)}
              disabled={runningBrief !== null}
            >
              <Text style={styles.secondaryBtnText}>
                {runningBrief === kind ? '...' : kind[0].toUpperCase() + kind.slice(1)}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <Pressable style={styles.signOutBtn} onPress={() => void handleSignOut()}>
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
  navCard: {
    backgroundColor: '#131722',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#1F2636',
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navTitle: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  navSub: {
    color: '#9CA3AF',
    fontSize: 12,
    marginTop: 2,
  },
  chevron: {
    color: '#60A5FA',
    fontSize: 22,
    fontWeight: '700',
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
  briefRow: {
    flexDirection: 'row',
    gap: 8,
  },
  briefBtn: {
    flex: 1,
    marginTop: 10,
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
