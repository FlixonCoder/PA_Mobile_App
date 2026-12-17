import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { supabase } from '@/api/supabase';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { MemoryCategory, MemoryFact } from '@/types/db';

const MEMORY_FACTS_KEY = ['memory_facts'] as const;

const CATEGORIES: ('all' | MemoryCategory)[] = [
  'all',
  'preference',
  'person',
  'goal',
  'routine',
  'decision',
  'profile',
  'commitment',
  'other',
];

export default function MemoryScreen() {
  const queryClient = useQueryClient();
  const showToast = useUIStore((s) => s.showToast);

  const { data: facts = [], isLoading, refetch } = useQuery({
    queryKey: MEMORY_FACTS_KEY,
    queryFn: async (): Promise<MemoryFact[]> => {
      const { data, error } = await supabase
        .from('memory_facts')
        .select('*')
        .is('valid_to', null)
        .order('pinned', { ascending: false })
        .order('importance', { ascending: false })
        .order('updated_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as MemoryFact[];
    },
  });

  const updateFact = useMutation({
    mutationFn: async (patch: {
      id: string;
      statement?: string;
      category?: MemoryCategory;
      pinned?: boolean;
    }) => {
      const { id, ...rest } = patch;
      const { error } = await supabase.from('memory_facts').update(rest).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MEMORY_FACTS_KEY });
    },
  });

  const deleteFact = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('memory_facts').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MEMORY_FACTS_KEY });
      showToast({ message: 'Memory fact deleted' });
    },
  });

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | MemoryCategory>('all');
  const [editing, setEditing] = useState<MemoryFact | null>(null);
  const [draftStatement, setDraftStatement] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return facts.filter((f) => {
      if (catFilter !== 'all' && f.category !== catFilter) return false;
      if (q) {
        const hay = `${f.statement} ${f.entity ?? ''} ${f.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [facts, search, catFilter]);

  return (
    <ScreenShell>
      <ScreenHeader title="Memory Facts" subtitle={`${facts.length} active`} showBack />

      <View style={styles.topBox}>
        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={15} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="Search remembered facts..."
            placeholderTextColor={colors.textMuted}
          />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horiz}>
          {CATEGORIES.map((cat) => (
            <Pressable
              key={cat}
              style={[styles.chip, catFilter === cat && styles.chipActive]}
              onPress={() => setCatFilter(cat)}
            >
              <Text style={[styles.chipText, catFilter === cat && styles.chipTextActive]}>
                {cat}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => void refetch()}
            tintColor={colors.accent}
          />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <EmptyState
            icon="bulb-outline"
            title="No stored facts yet"
            description="Say /remember ... in chat or talk naturally — durable facts appear here."
          />
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.catBadge}>
                {item.category} · imp {item.importance}
              </Text>
              <View style={styles.actionsRow}>
                <Pressable
                  style={styles.pinBtn}
                  onPress={() =>
                    void updateFact.mutateAsync({ id: item.id, pinned: !item.pinned })
                  }
                >
                  <Ionicons
                    name={item.pinned ? 'bookmark' : 'bookmark-outline'}
                    size={13}
                    color={colors.accent}
                  />
                  <Text style={styles.pinText}>{item.pinned ? 'Pinned' : 'Pin'}</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setEditing(item);
                    setDraftStatement(item.statement);
                  }}
                >
                  <Text style={styles.editText}>Edit</Text>
                </Pressable>
                <Pressable onPress={() => void deleteFact.mutateAsync(item.id)}>
                  <Text style={styles.delText}>Delete</Text>
                </Pressable>
              </View>
            </View>
            <Text style={styles.stmt}>{item.statement}</Text>
            {item.source_message_id ? (
              <Text style={styles.srcMeta}>
                Source message: {item.source_message_id.slice(0, 8)}...
              </Text>
            ) : null}
          </View>
        )}
      />

      <Modal
        visible={editing !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setEditing(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Edit Memory Fact</Text>
            <TextInput
              style={styles.modalInput}
              value={draftStatement}
              onChangeText={setDraftStatement}
              multiline
            />
            <View style={styles.modalBtns}>
              <Pressable onPress={() => setEditing(null)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.saveBtn}
                onPress={async () => {
                  if (!editing || !draftStatement.trim()) return;
                  await updateFact.mutateAsync({
                    id: editing.id,
                    statement: draftStatement.trim(),
                  });
                  setEditing(null);
                }}
              >
                <Text style={styles.saveText}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  topBox: {
    padding: space.lg,
    gap: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 9,
  },
  horiz: {
    flexGrow: 0,
  },
  chip: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 6,
  },
  chipActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  chipText: {
    color: colors.textSecondary,
    fontSize: 12,
    textTransform: 'capitalize',
  },
  chipTextActive: {
    color: colors.accent,
    fontWeight: '600',
  },
  listContent: {
    padding: space.lg,
    gap: 10,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 14,
    gap: 6,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  catBadge: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pinBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pinText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  editText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  delText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  stmt: {
    color: colors.text,
    fontSize: 14,
    lineHeight: 20,
  },
  srcMeta: {
    color: colors.textMuted,
    fontSize: 11,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 18,
    gap: 12,
  },
  modalTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  modalInput: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 14,
    padding: 12,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  modalBtns: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 16,
  },
  cancelText: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  saveBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  saveText: {
    color: colors.ctaText,
    fontSize: 14,
    fontWeight: '700',
  },
});
