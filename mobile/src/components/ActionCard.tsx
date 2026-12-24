import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirmAction, rejectAction, undoAction } from '@/api/chat';
import { CHAT_MESSAGES_KEY } from '@/api/queries/chat';
import { EVENTS_QUERY_KEY } from '@/api/queries/events';
import { PROJECTS_QUERY_KEY } from '@/api/queries/projects';
import { useTimezone } from '@/api/queries/profile';
import { TASKS_QUERY_KEY } from '@/api/queries/tasks';
import { supabase } from '@/api/supabase';
import { actionTiming } from '@/lib/dates';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { ActionCardData } from '@/types/db';

interface ActionCardProps {
  card: ActionCardData;
}

export function ActionCard({ card }: ActionCardProps) {
  const timezone = useTimezone();
  const timing = actionTiming(card.args ?? {}, timezone);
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
  // A typed “yes”, another device, or the server can settle this card too.
  useEffect(() => { setStatus(card.status); }, [card.status]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initialDraft);
  const [busy, setBusy] = useState(false);

  function invalidateDomainCaches() {
    void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
    void queryClient.invalidateQueries({ queryKey: ['memory_facts'] });
    void queryClient.invalidateQueries({ queryKey: ['profile'] });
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
      invalidateDomainCaches(); // It may have expired or been settled already.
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
        <Text style={styles.toolBadge}>{card.tool.replace(/_/g, ' ').toUpperCase()}</Text>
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
      {timing && <Text style={styles.notesPreview}>{timing} · {timezone}</Text>}

      {notesPreview ? (
        <Text style={styles.notesPreview} numberOfLines={3}>
          {notesPreview}
        </Text>
      ) : null}

      {card.tainted && status === 'proposed' ? (
        <Text style={styles.warnText}>
          This suggestion uses outside information. Review it before confirming.
        </Text>
      ) : null}

      {card.conflict_warning ? (
        <View style={styles.warnRow}>
          <Ionicons name="warning-outline" size={13} color={colors.warning} />
          <Text style={styles.warnText}>{card.conflict_warning}</Text>
        </View>
      ) : null}

      {editingTitle ? (
        <TextInput
          style={styles.editInput}
          value={titleDraft}
          onChangeText={setTitleDraft}
          placeholder="Edit title or note..."
          placeholderTextColor={colors.textMuted}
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
    marginTop: space.xs,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toolBadge: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  statusBadge: {
    color: colors.warning,
    fontSize: 10,
    fontWeight: '700',
  },
  badgeApplied: {
    color: colors.success,
  },
  badgeRejected: {
    color: colors.danger,
  },
  badgeUndone: {
    color: colors.textMuted,
  },
  summary: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  notesPreview: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  warnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  warnText: {
    color: colors.warning,
    fontSize: 11,
  },
  editInput: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.sm,
    color: colors.text,
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: space.sm,
    marginTop: 4,
  },
  confirmBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  confirmText: {
    color: colors.ctaText,
    fontSize: 12,
    fontWeight: '700',
  },
  editBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  editText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  rejectBtn: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  rejectText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
});
