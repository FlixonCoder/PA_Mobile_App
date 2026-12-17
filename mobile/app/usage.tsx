import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { fetchUsage, UsageSummary } from '@/api/chat';
import { supabase } from '@/api/supabase';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { colors, radius, space } from '@/theme/tokens';

export default function UsageScreen() {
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
    <ScreenShell>
      <ScreenHeader title="Model Usage" subtitle="Daily quota & Groq pool" showBack />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => void load()}
            tintColor={colors.accent}
          />
        }
      >
        {loading && !usage ? <ActivityIndicator color={colors.accent} /> : null}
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
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: space.lg,
    paddingBottom: 40,
    gap: 14,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: 8,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  statLine: {
    color: colors.text,
    fontSize: 14,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rowKey: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  rowVal: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  keyBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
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
    backgroundColor: colors.successSoft,
    color: colors.success,
  },
  badgeBad: {
    backgroundColor: colors.dangerSoft,
    color: colors.danger,
  },
  modelLine: {
    color: colors.textMuted,
    fontSize: 11,
  },
  warnCard: {
    backgroundColor: colors.warningSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
  },
  warnText: {
    color: colors.warning,
    fontSize: 13,
  },
  errorCard: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
});
