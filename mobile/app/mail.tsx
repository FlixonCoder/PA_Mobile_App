import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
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
import { useUIStore } from '@/store/ui';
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

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>‹ Back</Text>
        </Pressable>
        <Text style={styles.navTitle}>Mail Digest</Text>
        <Pressable
          style={styles.syncBtn}
          onPress={() => void handleRefresh()}
          disabled={syncing}
        >
          <Text style={styles.syncBtnText}>{syncing ? 'Syncing...' : 'Sync'}</Text>
        </Pressable>
      </View>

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
            <ActivityIndicator style={styles.loader} color="#60A5FA" />
          ) : (
            <Text style={styles.emptyText}>
              No email digests stored. Raw message bodies are never stored on the server.
            </Text>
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
  syncBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  syncBtnText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '700',
  },
  reauthBanner: {
    backgroundColor: '#3B181A',
    borderBottomWidth: 1,
    borderBottomColor: '#991B1B',
    padding: 12,
    gap: 4,
  },
  reauthTitle: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '700',
  },
  reauthCopy: {
    color: '#FECACA',
    fontSize: 12,
    lineHeight: 16,
  },
  infoBanner: {
    backgroundColor: '#172033',
    borderBottomWidth: 1,
    borderBottomColor: '#2B3B5E',
    padding: 12,
  },
  infoCopy: {
    color: '#BFDBFE',
    fontSize: 12,
    lineHeight: 16,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  filterPill: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  filterPillActive: {
    backgroundColor: '#1E3A8A',
    borderColor: '#60A5FA',
  },
  filterText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  filterTextActive: {
    color: '#DBEAFE',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 40,
    gap: 10,
  },
  proposalsSection: {
    marginBottom: 8,
    gap: 6,
  },
  sectionTitle: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.7,
  },
  loader: {
    marginTop: 24,
  },
  emptyText: {
    color: '#6B7280',
    textAlign: 'center',
    fontSize: 13,
    marginTop: 32,
  },
  card: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  impBadge: {
    color: '#93C5FD',
    fontSize: 10,
    fontWeight: '700',
  },
  impHigh: {
    color: '#FBBF24',
  },
  impLow: {
    color: '#6B7280',
  },
  flagBadge: {
    color: '#FCA5A5',
    backgroundColor: '#450A0A',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: '700',
  },
  timeText: {
    marginLeft: 'auto',
    color: '#6B7280',
    fontSize: 11,
  },
  senderText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  subjectText: {
    color: '#F3F4F6',
    fontSize: 14,
    fontWeight: '700',
  },
  summaryText: {
    color: '#D1D5DB',
    fontSize: 13,
    lineHeight: 18,
  },
  metaList: {
    gap: 2,
    marginTop: 2,
  },
  metaItem: {
    color: '#93C5FD',
    fontSize: 12,
  },
  deadlineText: {
    color: '#FCD34D',
    fontSize: 12,
    fontWeight: '600',
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 4,
  },
  gmailBtn: {
    backgroundColor: '#172033',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  gmailBtnText: {
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '600',
  },
});
