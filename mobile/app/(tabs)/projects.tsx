import { Ionicons } from '@expo/vector-icons';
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
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { colors, radius, space } from '@/theme/tokens';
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
    const cleanTitle = newTitle.trim() || 'Untitled Project';
    const created = await createProject.mutateAsync({
      title: cleanTitle,
      icon: null,
    });
    setNewModalVisible(false);
    setNewTitle('');
    router.push(`/projects/${created.id}`);
  }

  return (
    <ScreenShell edges={['top', 'left', 'right']}>
      <ScreenHeader
        title="Projects"
        subtitle={`${filteredProjects.length} ${showArchived ? 'archived' : 'active'}`}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerCta, pressed && styles.headerCtaPressed]}
            onPress={() => setNewModalVisible(true)}
          >
            <Ionicons name="add" size={18} color={colors.ctaText} />
            <Text style={styles.headerCtaText}>New</Text>
          </Pressable>
        }
      />

      <View style={styles.controlsBar}>
        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={15} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="Search projects or tags..."
            placeholderTextColor={colors.textMuted}
          />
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
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => void refetch()}
            tintColor={colors.accent}
          />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <EmptyState
            icon="folder-open-outline"
            title="No projects here"
            description="Create a workspace page with blocks, linked tasks, and scheduled meetings."
            actionLabel="Create Project"
            onAction={() => setNewModalVisible(true)}
          />
        }
        renderItem={({ item }) => {
          const prog = progressByProject.get(item.id) ?? { done: 0, total: 0 };
          const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
          const isStale =
            item.status === 'active' &&
            Date.now() - new Date(item.last_activity_at).getTime() > STALE_DAYS_MS;

          return (
            <Pressable
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
              onPress={() => router.push(`/projects/${item.id}`)}
            >
              <View style={styles.cardHeader}>
                <View style={styles.cardTitleRow}>
                  <Ionicons name="folder-outline" size={17} color={colors.accent} />
                  <Text style={styles.cardTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                </View>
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
            <TextInput
              style={styles.titleInput}
              value={newTitle}
              onChangeText={setNewTitle}
              placeholder="Project name"
              placeholderTextColor={colors.textMuted}
              autoFocus
              onSubmitEditing={handleCreateProject}
            />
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
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  headerCtaPressed: {
    opacity: 0.85,
  },
  headerCtaText: {
    color: colors.ctaText,
    fontSize: 13,
    fontWeight: '700',
  },
  controlsBar: {
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.sm,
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
    fontSize: 13,
    paddingVertical: 8,
  },
  filterRow: {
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
    fontWeight: '600',
  },
  chipTextActive: {
    color: colors.accent,
  },
  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sortLabel: {
    color: colors.textMuted,
    fontSize: 12,
  },
  sortChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  sortChipActive: {
    backgroundColor: colors.surfaceElevated,
  },
  sortText: {
    color: colors.textMuted,
    fontSize: 12,
    textTransform: 'capitalize',
  },
  sortTextActive: {
    color: colors.accent,
    fontWeight: '600',
  },
  listContent: {
    padding: space.lg,
    paddingBottom: 96,
    gap: 10,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 15,
    gap: 9,
  },
  cardPressed: {
    backgroundColor: colors.surfacePressed,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  cardTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  priority: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusPill: {
    backgroundColor: colors.surfaceElevated,
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  metaText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  staleBadge: {
    backgroundColor: colors.warningSoft,
    color: colors.warning,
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
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.accent,
  },
  progressLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    minWidth: 32,
    textAlign: 'right',
  },
  modalBackdrop: {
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
    padding: 20,
    gap: 14,
  },
  modalTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
  },
  titleInput: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 11,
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
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  createBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  createText: {
    color: colors.ctaText,
    fontSize: 14,
    fontWeight: '700',
  },
});
