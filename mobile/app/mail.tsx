import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { triggerGmailSync } from '@/api/gmail';
import {
  EMAIL_DIGESTS_KEY,
  EMAIL_PROPOSALS_KEY,
  GMAIL_STATUS_KEY,
  useEmailDigests,
  useEmailProposals,
  useGmailStatus,
} from '@/api/queries/gmail';
import { supabase } from '@/api/supabase';
import { ActionCard } from '@/components/ActionCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Button, Sheet, kit } from '@/components/ui/Kit';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { useProfile, useUpdateProfile } from '@/api/queries/profile';
import { nativeVoice } from '@/lib/nativeVoice';
import { DEFAULT_MAIL_TIMES } from '@/lib/phoneSync';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { ActionCardData, EmailDigest } from '@/types/db';

type FilterMode = 'all' | 'high' | 'flagged';

function formatReceived(iso: string): string {
  try {
    const dt = new Date(iso);
    return dt.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export default function MailDigestScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const showToast = useUIStore((s) => s.showToast);

  const { data: status } = useGmailStatus();
  const { data: digests = [], isLoading } = useEmailDigests();
  const { data: proposals = [] } = useEmailProposals();

  const [filter, setFilter] = useState<FilterMode>('all');
  const [syncing, setSyncing] = useState(false);
  const { data: profile } = useProfile();
  const updateProfile = useUpdateProfile();
  const times = profile?.settings.mail_check_times ?? DEFAULT_MAIL_TIMES;
  const [draft, setDraft] = useState<string[] | null>(null);
  const timesOk = !!draft?.every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));

  async function saveTimes() {
    if (!draft || !profile || !timesOk) return;
    const next = [...draft].sort();
    try {
      await updateProfile.mutateAsync({ settings: { ...profile.settings, mail_check_times: next } });
      await nativeVoice?.setMailTimes(next);
      setDraft(null);
      showToast({ message: `Mail checks at ${next.join(', ')}` });
    } catch {
      showToast({ message: 'Could not save the times. Try again.' });
    }
  }

  const filteredDigests = useMemo(() => {
    if (filter === 'high') {
      return digests.filter((d) => d.importance === 'high');
    }
    if (filter === 'flagged') {
      return digests.filter((d) => d.injection_suspected);
    }
    return digests;
  }, [digests, filter]);

  const proposalCards: ActionCardData[] = useMemo(
    () =>
      proposals.map((p) => ({
        type: 'action',
        action_id: p.id,
        tool: p.tool,
        summary: p.summary,
        args: p.args,
        risk: 'high',
        tainted: p.tainted,
        status: 'proposed',
      })),
    [proposals],
  );

  async function handleRefresh() {
    if (syncing) return;
    setSyncing(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      const res = await triggerGmailSync(token);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: GMAIL_STATUS_KEY }),
        queryClient.invalidateQueries({ queryKey: EMAIL_DIGESTS_KEY }),
        queryClient.invalidateQueries({ queryKey: EMAIL_PROPOSALS_KEY }),
      ]);
      showToast({
        message: `Synced ${res.ingested} email(s), ${res.proposals} proposal(s)`,
      });
    } catch (err) {
      await queryClient.invalidateQueries({ queryKey: GMAIL_STATUS_KEY });
      showToast({ message: err instanceof Error ? err.message : 'Gmail sync failed' });
    } finally {
      setSyncing(false);
    }
  }

  function handleOpenInGmail(gmailMessageId: string) {
    const url = `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(gmailMessageId)}`;
    void Linking.openURL(url);
  }

  const _unusedRouter = router;
  return (
    <ScreenShell>
      <ScreenHeader
        title="Mail Digest"
        subtitle={status?.connected ? status.email ?? 'Connected' : 'Read-only triage'}
        showBack
        rightSlot={
          <Pressable
            style={styles.syncBtn}
            onPress={() => void handleRefresh()}
            disabled={syncing}
          >
            <Ionicons name="refresh-outline" size={14} color={colors.text} />
            <Text style={styles.syncBtnText}>{syncing ? 'Syncing' : 'Sync'}</Text>
          </Pressable>
        }
      />

      {status?.status === 'needs_reauth' ? (
        <View style={styles.reauthBanner}>
          <Text style={styles.reauthTitle}>Reconnect Gmail Required</Text>
          <Text style={styles.reauthCopy}>
            Your read-only Gmail token expired or was revoked. Re-run `python ..\scripts\gmail_auth.py`
            inside `backend/.venv` to resume email digests.
          </Text>
        </View>
      ) : null}

      {status && !status.connected ? (
        <View style={styles.infoBanner}>
          <Text style={styles.infoCopy}>
            Gmail is not connected yet. Configure `credentials.json` and run `scripts/gmail_auth.py`
            inside `backend/.venv`, or configure triage rules in Settings.
          </Text>
        </View>
      ) : null}

      {status?.connected ? (
        <View style={[kit.between, { paddingHorizontal: space.lg, paddingTop: space.md }]}>
          <Text style={[kit.soft, { flex: 1 }]}>
            Checked at {times.join(', ')}. You’re alerted only if something needs you that day.
          </Text>
          <Button small label="Change" onPress={() => setDraft([...times])} />
        </View>
      ) : null}
      <Sheet title="Check my mail at" visible={!!draft} close={() => setDraft(null)}>
        <View style={kit.row}>
          {draft?.map((t, i) => (
            <TextInput key={i} style={[kit.input, { flex: 1, textAlign: 'center' }]} value={t} maxLength={5}
              accessibilityLabel={`Mail check ${i + 1}, 24-hour time`}
              onChangeText={(v) => setDraft(draft.map((d, j) => (j === i ? v : d)))} />
          ))}
        </View>
        <Text style={kit.faint}>Use 24-hour times like 08:00.</Text>
        <Button kind="main" label="Save" disabled={!timesOk} onPress={() => void saveTimes()} />
      </Sheet>

      <View style={styles.filterRow}>
        {(['all', 'high', 'flagged'] as FilterMode[]).map((mode) => (
          <Pressable
            key={mode}
            style={[styles.filterPill, filter === mode && styles.filterPillActive]}
            onPress={() => setFilter(mode)}
          >
            <Text style={[styles.filterText, filter === mode && styles.filterTextActive]}>
              {mode === 'all' ? 'All' : mode === 'high' ? 'High Priority' : 'Flagged'}
            </Text>
          </Pressable>
        ))}
      </View>

      <FlatList<EmailDigest>
        data={filteredDigests}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          proposalCards.length > 0 ? (
            <View style={styles.proposalsSection}>
              <Text style={styles.sectionTitle}>
                Suggested Actions from Email ({proposalCards.length})
              </Text>
              {proposalCards.map((card) => (
                <ActionCard key={card.action_id} card={card} />
              ))}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          isLoading ? (
            <ActivityIndicator style={styles.loader} color={colors.accent} />
          ) : (
            <EmptyState
              icon="mail-open-outline"
              title="No email digests"
              description="Raw email bodies are never persisted. Sync Gmail to inspect VIP and priority digests."
            />
          )
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardTop}>
              <Text
                style={[
                  styles.impBadge,
                  item.importance === 'high' && styles.impHigh,
                  item.importance === 'low' && styles.impLow,
                ]}
              >
                {item.importance.toUpperCase()}
              </Text>
              {item.injection_suspected ? (
                <Text style={styles.flagBadge}>INJECTION SUSPECTED</Text>
              ) : null}
              <Text style={styles.timeText}>{formatReceived(item.received_at)}</Text>
            </View>

            <Text style={styles.senderText} numberOfLines={1}>
              {item.from_name || item.from_addr || 'Unknown sender'}
            </Text>
            <Text style={styles.subjectText}>{item.subject || '(No subject)'}</Text>
            <Text style={styles.summaryText}>{item.summary}</Text>

            {Array.isArray(item.action_items) && item.action_items.length > 0 ? (
              <View style={styles.metaList}>
                {item.action_items.map((act, idx) => (
                  <Text key={idx} style={styles.metaItem}>
                    • {act}
                  </Text>
                ))}
              </View>
            ) : null}

            {Array.isArray(item.deadlines) && item.deadlines.length > 0 ? (
              <Text style={styles.deadlineText}>Deadlines: {item.deadlines.join(', ')}</Text>
            ) : null}

            <View style={styles.cardFooter}>
              <Pressable
                style={styles.gmailBtn}
                onPress={() => handleOpenInGmail(item.gmail_message_id)}
              >
                <Text style={styles.gmailBtnText}>Open in Gmail ↗</Text>
              </Pressable>
            </View>
          </View>
        )}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  syncBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  syncBtnText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  reauthBanner: {
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
    padding: space.md,
    gap: 4,
  },
  reauthTitle: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '700',
  },
  reauthCopy: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  infoBanner: {
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    padding: space.md,
  },
  infoCopy: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  filterRow: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  filterPill: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  filterPillActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  filterText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  filterTextActive: {
    color: colors.accent,
  },
  listContent: {
    paddingHorizontal: space.lg,
    paddingBottom: 40,
    gap: 10,
  },
  proposalsSection: {
    marginBottom: 8,
    gap: 6,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.7,
  },
  loader: {
    marginTop: 24,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 13,
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  impBadge: {
    color: colors.info,
    fontSize: 10,
    fontWeight: '700',
  },
  impHigh: {
    color: colors.accent,
  },
  impLow: {
    color: colors.textMuted,
  },
  flagBadge: {
    color: colors.danger,
    backgroundColor: colors.dangerSoft,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: '700',
  },
  timeText: {
    marginLeft: 'auto',
    color: colors.textMuted,
    fontSize: 11,
  },
  senderText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  subjectText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  summaryText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  metaList: {
    gap: 2,
    marginTop: 2,
  },
  metaItem: {
    color: colors.accent,
    fontSize: 12,
  },
  deadlineText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 4,
  },
  gmailBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  gmailBtnText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: '600',
  },
});
