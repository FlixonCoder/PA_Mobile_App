import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { fetchUsage, UsageSummary } from '@/api/chat';
import { supabase } from '@/api/supabase';

export default function UsageScreen() {
  const router = useRouter();
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setErrorMsg('Not authenticated.');
        return;
      }
      const res = await fetchUsage(token);
      setUsage(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load usage.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>← More</Text>
        </Pressable>
        <Text style={styles.navTitle}>LLM Usage</Text>
        <View style={styles.spacer} />
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={() => void load()} />
        }
      >
        {loading && !usage ? <ActivityIndicator color="#60A5FA" /> : null}
        {errorMsg ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        {usage ? (
          <>
            {usage.warning_80pct ? (
              <View style={styles.warnCard}>
                <Text style={styles.warnText}>
                  Pool warning: over 80% of daily Groq requests used ({usage.pool_remaining_pct}% remaining).
                </Text>
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Today (UTC)</Text>
              <Text style={styles.statLine}>
                Tokens In: {usage.today_tokens_in.toLocaleString()}
              </Text>
              <Text style={styles.statLine}>
                Tokens Out: {usage.today_tokens_out.toLocaleString()}
              </Text>
              <Text style={styles.statLine}>
                Cached Tokens: {usage.today_cached_tokens.toLocaleString()}
              </Text>
              <Text style={styles.statLine}>
                Pool Remaining: {usage.pool_remaining_pct}%
              </Text>
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>By Tier</Text>
              {Object.keys(usage.by_tier).length === 0 ? (
                <Text style={styles.muted}>No calls logged today.</Text>
              ) : (
                Object.entries(usage.by_tier).map(([tier, stats]) => (
                  <View key={tier} style={styles.row}>
                    <Text style={styles.rowKey}>{tier.toUpperCase()}</Text>
                    <Text style={styles.rowVal}>
                      {stats.calls} calls · {stats.tokens_in} in / {stats.tokens_out} out
                      {stats.errors > 0 ? ` · ${stats.errors} err` : ''}
                    </Text>
                  </View>
                ))
              )}
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Key Pool (Labels Only)</Text>
              {usage.pool.length === 0 ? (
                <Text style={styles.muted}>No keys configured on backend.</Text>
              ) : (
                usage.pool.map((slot) => (
                  <View key={slot.key_label} style={styles.keyBox}>
                    <View style={styles.row}>
                      <Text style={styles.rowKey}>{slot.key_label}</Text>
                      <Text
                        style={[
                          styles.badge,
                          slot.auth_rejected ? styles.badgeBad : styles.badgeOk,
                        ]}
                      >
                        {slot.auth_rejected ? 'REJECTED' : 'ACTIVE'}
                      </Text>
                    </View>
                    {slot.models.map((m) => (
                      <Text key={m.model} style={styles.modelLine}>
                        {m.model}: TPM {m.tpm_remaining}/{m.tpm_limit} · RPD{' '}
                        {m.rpd_remaining ?? '∞'}/{m.rpd_limit ?? '∞'} · breaker={m.breaker}
                        {m.errors_429 > 0 ? ` · 429s=${m.errors_429}` : ''}
                      </Text>
                    ))}
                  </View>
                ))
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  navBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  backText: {
    color: '#93C5FD',
    fontSize: 15,
    fontWeight: '600',
  },
  navTitle: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  spacer: {
    width: 56,
  },
  content: {
    padding: 16,
    gap: 14,
  },
  card: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 8,
  },
  sectionTitle: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  statLine: {
    color: '#F3F4F6',
    fontSize: 14,
  },
  muted: {
    color: '#6B7280',
    fontSize: 13,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rowKey: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '700',
  },
  rowVal: {
    color: '#D1D5DB',
    fontSize: 12,
  },
  keyBox: {
    borderTopWidth: 1,
    borderTopColor: '#1F2636',
    paddingTop: 8,
    gap: 4,
  },
  badge: {
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badgeOk: {
    backgroundColor: '#064E3B',
    color: '#6EE7B7',
  },
  badgeBad: {
    backgroundColor: '#7F1D1D',
    color: '#FCA5A5',
  },
  modelLine: {
    color: '#9CA3AF',
    fontSize: 11,
  },
  warnCard: {
    backgroundColor: '#2E1E0F',
    borderColor: '#B45309',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  warnText: {
    color: '#FDE68A',
    fontSize: 13,
  },
  errorCard: {
    backgroundColor: '#2D1619',
    borderColor: '#7F1D1D',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 13,
  },
});
