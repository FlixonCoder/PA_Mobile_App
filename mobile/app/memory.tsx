import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { supabase } from '@/api/supabase';
import { useUIStore } from '@/store/ui';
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
  const router = useRouter();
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
    <SafeAreaView style={styles.container}>
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>← More</Text>
        </Pressable>
        <Text style={styles.navTitle}>Memory Facts</Text>
        <View style={styles.spacer} />
      </View>

      <View style={styles.topBox}>
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder="Search remembered facts..."
          placeholderTextColor="#6B7280"
        />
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
          <RefreshControl refreshing={isLoading} onRefresh={() => void refetch()} />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            No stored facts yet. Say `/remember ...` in chat or continue chatting naturally.
          </Text>
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.catBadge}>
                {item.category} · imp {item.importance}
              </Text>
              <View style={styles.actionsRow}>
                <Pressable
                  onPress={() =>
                    void updateFact.mutateAsync({ id: item.id, pinned: !item.pinned })
                  }
                >
                  <Text style={styles.pinText}>{item.pinned ? '📌 Pinned' : 'Pin'}</Text>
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
  topBox: {
    padding: 14,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  searchInput: {
    backgroundColor: '#131722',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F3F4F6',
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  horiz: {
    flexGrow: 0,
  },
  chip: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 6,
  },
  chipActive: {
    backgroundColor: '#1E3A8A',
    borderColor: '#60A5FA',
  },
  chipText: {
    color: '#9CA3AF',
    fontSize: 12,
    textTransform: 'capitalize',
  },
  chipTextActive: {
    color: '#DBEAFE',
    fontWeight: '600',
  },
  listContent: {
    padding: 14,
    gap: 10,
  },
  emptyText: {
    color: '#6B7280',
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 40,
  },
  card: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 6,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  catBadge: {
    color: '#60A5FA',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  pinText: {
    color: '#FBBF24',
    fontSize: 12,
    fontWeight: '600',
  },
  editText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
  },
  delText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  stmt: {
    color: '#F3F4F6',
    fontSize: 14,
    lineHeight: 20,
  },
  srcMeta: {
    color: '#6B7280',
    fontSize: 11,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    padding: 18,
    gap: 12,
  },
  modalTitle: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  modalInput: {
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F9FAFB',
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
    color: '#9CA3AF',
    fontSize: 14,
  },
  saveBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  saveText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
});
