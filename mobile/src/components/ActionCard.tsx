import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirmAction, rejectAction, undoAction } from '@/api/chat';
import { CHAT_MESSAGES_KEY } from '@/api/queries/chat';
import { EVENTS_QUERY_KEY } from '@/api/queries/events';
import { PROJECTS_QUERY_KEY } from '@/api/queries/projects';
import { TASKS_QUERY_KEY } from '@/api/queries/tasks';
import { supabase } from '@/api/supabase';
import { useUIStore } from '@/store/ui';
import type { ActionCardData } from '@/types/db';

interface ActionCardProps {
  card: ActionCardData;
}

export function ActionCard({ card }: ActionCardProps) {
  const queryClient = useQueryClient();
  const showToast = useUIStore((s) => s.showToast);

  const initialDraft =
    typeof card.args?.title === 'string'
      ? card.args.title
      : typeof card.args?.text === 'string'
        ? card.args.text
        : typeof card.args?.description === 'string'
          ? card.args.description
          : typeof card.args?.notes === 'string'
            ? card.args.notes
            : typeof card.args?.append_notes === 'string'
              ? card.args.append_notes
              : '';
  const notesPreview =
    typeof card.args?.append_notes === 'string'
      ? card.args.append_notes
      : typeof card.args?.description === 'string'
        ? card.args.description
        : typeof card.args?.notes === 'string'
          ? card.args.notes
          : null;
  const canEdit =
    typeof card.args?.title === 'string' ||
    typeof card.args?.text === 'string' ||
    typeof card.args?.description === 'string' ||
    typeof card.args?.notes === 'string' ||
    typeof card.args?.append_notes === 'string';

  const [status, setStatus] = useState(card.status);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initialDraft);
  const [busy, setBusy] = useState(false);

  function invalidateDomainCaches() {
    void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
  }

  async function getToken(): Promise<string | null> {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }

  async function handleConfirm() {
    const token = await getToken();
    if (!token || busy) return;
    setBusy(true);
    try {
      let nextArgs: Record<string, unknown> | undefined;
      if (editingTitle && titleDraft.trim()) {
        nextArgs = { ...card.args };
        if ('title' in nextArgs && typeof nextArgs.title === 'string') {
          nextArgs.title = titleDraft.trim();
        } else if ('text' in nextArgs && typeof nextArgs.text === 'string') {
          nextArgs.text = titleDraft.trim();
        } else if ('append_notes' in nextArgs && typeof nextArgs.append_notes === 'string') {
          nextArgs.append_notes = titleDraft.trim();
        } else if ('description' in nextArgs && typeof nextArgs.description === 'string') {
          nextArgs.description = titleDraft.trim();
        } else if ('notes' in nextArgs && typeof nextArgs.notes === 'string') {
          nextArgs.notes = titleDraft.trim();
        }
      }
      await confirmAction(token, card.action_id, nextArgs);
      setStatus('applied');
      setEditingTitle(false);
      invalidateDomainCaches();
      showToast({
        message: `Confirmed: ${card.summary}`,
        undoLabel: 'Undo',
        onUndo: () => void handleUndo(),
      });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Confirm failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    const token = await getToken();
    if (!token || busy) return;
    setBusy(true);
    try {
      await rejectAction(token, card.action_id);
      setStatus('rejected');
      invalidateDomainCaches();
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Reject failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo() {
    const token = await getToken();
    if (!token || busy) return;
    setBusy(true);
    try {
      await undoAction(token, card.action_id);
      setStatus('undone');
      invalidateDomainCaches();
      showToast({ message: `Undone: ${card.summary}` });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Undo failed' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.toolBadge}>{card.tool}</Text>
        <Text
          style={[
            styles.statusBadge,
            status === 'applied' && styles.badgeApplied,
            status === 'rejected' && styles.badgeRejected,
            status === 'undone' && styles.badgeUndone,
          ]}
        >
          {status.toUpperCase()}
        </Text>
      </View>

      <Text style={styles.summary}>{card.summary}</Text>

      {notesPreview ? (
        <Text style={styles.notesPreview} numberOfLines={3}>
          {notesPreview}
        </Text>
      ) : null}

      {card.tainted ? (
        <Text style={styles.warnText}>
          Untrusted content in context — explicit confirmation required.
        </Text>
      ) : null}

      {card.conflict_warning ? (
        <Text style={styles.warnText}>⚠ {card.conflict_warning}</Text>
      ) : null}

      {editingTitle ? (
        <TextInput
          style={styles.editInput}
          value={titleDraft}
          onChangeText={setTitleDraft}
          placeholder="Edit title or note..."
          placeholderTextColor="#6B7280"
        />
      ) : null}

      {status === 'proposed' ? (
        <View style={styles.actionsRow}>
          <Pressable
            style={styles.confirmBtn}
            onPress={() => void handleConfirm()}
            disabled={busy}
          >
            <Text style={styles.confirmText}>Confirm</Text>
          </Pressable>
          {canEdit ? (
            <Pressable
              style={styles.editBtn}
              onPress={() => setEditingTitle((v) => !v)}
              disabled={busy}
            >
              <Text style={styles.editText}>{editingTitle ? 'Done Edit' : 'Edit'}</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={styles.rejectBtn}
            onPress={() => void handleReject()}
            disabled={busy}
          >
            <Text style={styles.rejectText}>Reject</Text>
          </Pressable>
        </View>
      ) : null}

      {status === 'applied' ? (
        <View style={styles.actionsRow}>
          <Pressable
            style={styles.editBtn}
            onPress={() => void handleUndo()}
            disabled={busy}
          >
            <Text style={styles.editText}>Undo</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 8,
    backgroundColor: '#0F131C',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toolBadge: {
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '700',
  },
  statusBadge: {
    color: '#FBBF24',
    fontSize: 10,
    fontWeight: '700',
  },
  badgeApplied: {
    color: '#34D399',
  },
  badgeRejected: {
    color: '#FCA5A5',
  },
  badgeUndone: {
    color: '#9CA3AF',
  },
  summary: {
    color: '#F3F4F6',
    fontSize: 13,
    fontWeight: '600',
  },
  notesPreview: {
    color: '#9CA3AF',
    fontSize: 12,
    lineHeight: 16,
  },
  warnText: {
    color: '#FCD34D',
    fontSize: 11,
  },
  editInput: {
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 8,
    color: '#F9FAFB',
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  confirmBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  confirmText: {
    color: '#0B0D12',
    fontSize: 12,
    fontWeight: '700',
  },
  editBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  editText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
  },
  rejectBtn: {
    backgroundColor: '#2D1619',
    borderColor: '#7F1D1D',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  rejectText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
});
