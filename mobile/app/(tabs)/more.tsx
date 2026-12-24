import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { ComponentProps, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { fetchMe, isBackendConfigured, pingHealth } from '@/api/backend';
import { BriefingKind, generateBriefing } from '@/api/briefing';
import { CHAT_MESSAGES_KEY } from '@/api/queries/chat';
import { supabase } from '@/api/supabase';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { clearPersistedQueryCache } from '@/lib/queryPersistence';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const WORKSPACE_LINKS: {
  route: '/health' | '/focus' | '/notes' | '/mail' | '/news' | '/memory' | '/usage' | '/settings';
  title: string;
  sub: string;
  icon: IoniconName;
}[] = [
  {
    route: '/health',
    title: 'Health',
    sub: 'Food, water, exercise, sleep & weight',
    icon: 'nutrition-outline',
  },
  {
    route: '/focus',
    title: 'Focus',
    sub: 'Screen time, app limits & blocking',
    icon: 'flash-outline',
  },
  {
    route: '/notes',
    title: 'Notes & Ideas',
    sub: 'Talk it out, get it back organised',
    icon: 'mic-outline',
  },
  {
    route: '/mail',
    title: 'Mail Digest',
    sub: 'VIP triage, deadlines & email-derived proposals',
    icon: 'mail-outline',
  },
  {
    route: '/news',
    title: 'News Digest',
    sub: 'Topic-ranked headlines & source health',
    icon: 'newspaper-outline',
  },
  {
    route: '/memory',
    title: 'Memory Facts',
    sub: 'Inspect, pin, edit, or forget stored facts',
    icon: 'bulb-outline',
  },
  {
    route: '/usage',
    title: 'Model Usage',
    sub: 'Daily token quota & key pool status',
    icon: 'stats-chart-outline',
  },
  {
    route: '/settings',
    title: 'Settings & Privacy',
    sub: 'Timezone, App Lock, Gmail rules, export & wipe',
    icon: 'settings-outline',
  },
];

export default function MoreScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string>('Unknown');
  const [probeResult, setProbeResult] = useState<string>('Not verified yet');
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
    setProbeResult('Checking /health and JWT...');
    setBackendStatus('warming');
    try {
      const health = await pingHealth();
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (token) {
        const me = await fetchMe(token);
        setProbeResult(`Connected v${health.version} · ${me.user_id.slice(0, 8)}`);
      } else {
        setProbeResult(`Healthy v${health.version} (no session token)`);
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
      showToast({ message: `${kind} briefing posted to Assistant` });
      router.push('/(tabs)/chat');
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Briefing failed' });
    } finally {
      setRunningBrief(null);
    }
  }

  return (
    <ScreenShell edges={['top', 'left', 'right']}>
      <ScreenHeader title="Workspace" subtitle={email} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.group}>
          {WORKSPACE_LINKS.map((item, idx) => (
            <Pressable
              key={item.route}
              style={({ pressed }) => [
                styles.navRow,
                idx > 0 && styles.rowBorder,
                pressed && styles.pressedRow,
              ]}
              onPress={() => router.push(item.route)}
            >
              <View style={styles.iconBadge}>
                <Ionicons name={item.icon} size={18} color={colors.accent} />
              </View>
              <View style={styles.navCopy}>
                <Text style={styles.navTitle}>{item.title}</Text>
                <Text style={styles.navSub}>{item.sub}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>
          ))}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>On-Demand Briefings</Text>
          <View style={styles.briefRow}>
            {(['morning', 'evening', 'weekly'] as BriefingKind[]).map((kind) => (
              <Pressable
                key={kind}
                style={({ pressed }) => [
                  styles.briefBtn,
                  pressed && styles.pressedRow,
                ]}
                onPress={() => void handleGenerateBriefing(kind)}
                disabled={runningBrief !== null}
              >
                <Text style={styles.briefBtnText}>
                  {runningBrief === kind ? '...' : kind[0].toUpperCase() + kind.slice(1)}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>Backend Diagnostics</Text>
          <Text style={styles.value}>{probeResult}</Text>
          <Pressable
            style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressedRow]}
            onPress={() => void handleProbeBackend()}
          >
            <Text style={styles.secondaryBtnText}>Verify Connection & JWT</Text>
          </Pressable>
        </View>

        <Pressable
          style={({ pressed }) => [styles.signOutBtn, pressed && styles.pressedDanger]}
          onPress={() => void handleSignOut()}
        >
          <Text style={styles.signOutText}>Sign Out</Text>
        </Pressable>
      </ScrollView>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: space.lg,
    paddingBottom: 96,
    gap: space.lg,
  },
  group: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: 14,
  },
  rowBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  pressedRow: {
    backgroundColor: colors.surfacePressed,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navCopy: {
    flex: 1,
  },
  navTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  navSub: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  briefRow: {
    flexDirection: 'row',
    gap: space.sm,
    marginTop: 4,
  },
  briefBtn: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 11,
    alignItems: 'center',
  },
  briefBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  value: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  secondaryBtn: {
    marginTop: 4,
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  signOutBtn: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  pressedDanger: {
    opacity: 0.85,
  },
  signOutText: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '700',
  },
});
