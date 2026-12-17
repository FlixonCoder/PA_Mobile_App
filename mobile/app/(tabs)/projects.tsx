import { useRouter } from 'expo-router';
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

import { useCreateProject, useProjects } from '@/api/queries/projects';
import { useTasks } from '@/api/queries/tasks';
import type { Project, ProjectStatus } from '@/types/db';

type StatusFilter = 'all' | ProjectStatus;
type SortKey = 'updated' | 'due' | 'priority' | 'title';

const STATUS_LABELS: Record<ProjectStatus, string> = {
  not_started: 'Not started',
  active: 'Active',
  paused: 'Paused',
  done: 'Done',
};

const STALE_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export default function ProjectsScreen() {
  const router = useRouter();
  const { data: projects = [], isLoading, refetch } = useProjects();
  const { data: tasks = [] } = useTasks();
  const createProject = useCreateProject();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('updated');
  const [showArchived, setShowArchived] = useState(false);

  const [newModalVisible, setNewModalVisible] = useState(false);
  const [newIcon, setNewIcon] = useState('🚀');
  const [newTitle, setNewTitle] = useState('');

  const progressByProject = useMemo(() => {
    const map = new Map<string, { done: number; total: number }>();
    for (const t of tasks) {
      if (!t.project_id) continue;
      const cur = map.get(t.project_id) ?? { done: 0, total: 0 };
      cur.total += 1;
      if (t.status === 'done') cur.done += 1;
      map.set(t.project_id, cur);
    }
    return map;
  }, [tasks]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (p.archived !== showArchived) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (q) {
        const hay = `${p.title} ${p.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a: Project, b: Project) => {
      if (sortBy === 'priority') return a.priority - b.priority;
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'due') {
        if (!a.due_date && !b.due_date) return 0;
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date.localeCompare(b.due_date);
      }
      return b.updated_at.localeCompare(a.updated_at);
    });
    return list;
  }, [projects, search, statusFilter, sortBy, showArchived]);

  async function handleCreateProject() {
    const cleanTitle = newTitle.trim() || 'Untitled';
    const created = await createProject.mutateAsync({
      title: cleanTitle,
      icon: newIcon.trim() || '📌',
    });
    setNewModalVisible(false);
    setNewTitle('');
    router.push(`/projects/${created.id}`);
  }

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        <View style={styles.searchRow}>
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="Search projects..."
            placeholderTextColor="#6B7280"
          />
          <Pressable
            style={styles.newBtn}
            onPress={() => setNewModalVisible(true)}
          >
            <Text style={styles.newBtnText}>+ New</Text>
          </Pressable>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterRow}>
          {(['all', 'active', 'not_started', 'paused', 'done'] as const).map((st) => (
            <Pressable
              key={st}
              style={[styles.chip, statusFilter === st && styles.chipActive]}
              onPress={() => setStatusFilter(st)}
            >
              <Text style={[styles.chipText, statusFilter === st && styles.chipTextActive]}>
                {st === 'all' ? 'All' : STATUS_LABELS[st]}
              </Text>
            </Pressable>
          ))}
          <Pressable
            style={[styles.chip, showArchived && styles.chipActive]}
            onPress={() => setShowArchived((v) => !v)}
          >
            <Text style={[styles.chipText, showArchived && styles.chipTextActive]}>
              Archived
            </Text>
          </Pressable>
        </ScrollView>

        <View style={styles.sortRow}>
          <Text style={styles.sortLabel}>Sort:</Text>
          {(['updated', 'due', 'priority', 'title'] as const).map((key) => (
            <Pressable
              key={key}
              style={[styles.sortChip, sortBy === key && styles.sortChipActive]}
              onPress={() => setSortBy(key)}
            >
              <Text style={[styles.sortText, sortBy === key && styles.sortTextActive]}>
                {key}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <FlatList
        data={filteredProjects}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={isLoading} onRefresh={() => void refetch()} />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>No projects yet</Text>
            <Text style={styles.emptyCopy}>
              Tap "+ New" to create a Notion-style project page with blocks and linked tasks.
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const prog = progressByProject.get(item.id) ?? { done: 0, total: 0 };
          const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
          const isStale =
            item.status === 'active' &&
            Date.now() - new Date(item.last_activity_at).getTime() > STALE_DAYS_MS;

          return (
            <Pressable
              style={styles.card}
              onPress={() => router.push(`/projects/${item.id}`)}
            >
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {item.icon ? `${item.icon} ` : '📄 '}
                  {item.title}
                </Text>
                <Text style={styles.priority}>P{item.priority}</Text>
              </View>

              <View style={styles.metaRow}>
                <Text style={styles.statusPill}>{STATUS_LABELS[item.status]}</Text>
                {item.due_date ? (
                  <Text style={styles.metaText}>Due {item.due_date}</Text>
                ) : null}
                {isStale ? <Text style={styles.staleBadge}>Stale 14d+</Text> : null}
              </View>

              <View style={styles.progressRow}>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${pct}%` }]} />
                </View>
                <Text style={styles.progressLabel}>
                  {prog.done}/{prog.total}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />

      <Modal
        visible={newModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setNewModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Project</Text>
            <View style={styles.modalInputs}>
              <TextInput
                style={styles.iconInput}
                value={newIcon}
                onChangeText={setNewIcon}
                maxLength={4}
              />
              <TextInput
                style={styles.titleInput}
                value={newTitle}
                onChangeText={setNewTitle}
                placeholder="Project name"
                placeholderTextColor="#6B7280"
                autoFocus
                onSubmitEditing={handleCreateProject}
              />
            </View>
            <View style={styles.modalActions}>
              <Pressable
                style={styles.cancelBtn}
                onPress={() => setNewModalVisible(false)}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.createBtn} onPress={handleCreateProject}>
                <Text style={styles.createText}>Create</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  topBar: {
    backgroundColor: '#0F131C',
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  searchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F3F4F6',
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  newBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 10,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  newBtnText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
  filterRow: {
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
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#DBEAFE',
  },
  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sortLabel: {
    color: '#6B7280',
    fontSize: 12,
  },
  sortChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  sortChipActive: {
    backgroundColor: '#1E293B',
  },
  sortText: {
    color: '#6B7280',
    fontSize: 12,
    textTransform: 'capitalize',
  },
  sortTextActive: {
    color: '#93C5FD',
    fontWeight: '600',
  },
  listContent: {
    padding: 14,
    paddingBottom: 90,
    gap: 10,
  },
  card: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 8,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: {
    flex: 1,
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  priority: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusPill: {
    backgroundColor: '#1E293B',
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  metaText: {
    color: '#9CA3AF',
    fontSize: 12,
  },
  staleBadge: {
    backgroundColor: '#2E1E0F',
    color: '#FBBF24',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  progressTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#1F2636',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#34D399',
  },
  progressLabel: {
    color: '#9CA3AF',
    fontSize: 12,
    minWidth: 32,
    textAlign: 'right',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 20,
  },
  emptyTitle: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 6,
  },
  emptyCopy: {
    color: '#9CA3AF',
    fontSize: 13,
    textAlign: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 16,
    padding: 20,
    gap: 14,
  },
  modalTitle: {
    color: '#F3F4F6',
    fontSize: 17,
    fontWeight: '700',
  },
  modalInputs: {
    flexDirection: 'row',
    gap: 8,
  },
  iconInput: {
    width: 52,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F9FAFB',
    fontSize: 18,
    textAlign: 'center',
    paddingVertical: 10,
  },
  titleInput: {
    flex: 1,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F9FAFB',
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  cancelText: {
    color: '#9CA3AF',
    fontSize: 14,
    fontWeight: '600',
  },
  createBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  createText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
});
