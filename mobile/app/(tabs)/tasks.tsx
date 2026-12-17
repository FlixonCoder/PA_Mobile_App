import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useTimezone } from '@/api/queries/profile';
import { useProjects } from '@/api/queries/projects';
import {
  useCompleteTask,
  useCreateTask,
  useTasks,
  useUpdateTask,
} from '@/api/queries/tasks';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { TaskDetailModal } from '@/features/tasks/TaskDetailModal';
import {
  formatDateTime,
  getTaskGroup,
  parseQuickAdd,
  TaskGroupKey,
} from '@/lib/dates';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { Priority, Task } from '@/types/db';

type KindFilter = 'all' | 'task' | 'commitment' | 'waiting';

const GROUP_ORDER: { key: TaskGroupKey; label: string }[] = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming (7 days)' },
  { key: 'later', label: 'Later' },
  { key: 'no_date', label: 'No Date' },
  { key: 'completed', label: 'Completed' },
];

const PRIORITY_COLORS: Record<Priority, string> = {
  1: colors.danger,
  2: colors.accent,
  3: colors.info,
  4: colors.textMuted,
};

export default function TasksScreen() {
  const timezone = useTimezone();
  const { data: tasks = [], isLoading, refetch } = useTasks();
  const { data: projects = [] } = useProjects();
  const createTask = useCreateTask();
  const completeTask = useCompleteTask();
  const updateTask = useUpdateTask();
  const showToast = useUIStore((s) => s.showToast);

  const [quickInput, setQuickInput] = useState('');
  const [searchText, setSearchText] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [priorityFilter, setPriorityFilter] = useState<Priority | null>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  const [modalVisible, setModalVisible] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );

  const parsedPreview = useMemo(() => {
    if (!quickInput.trim()) return null;
    return parseQuickAdd(quickInput, new Date(), projects, timezone);
  }, [quickInput, projects, timezone]);

  const openCount = useMemo(
    () => tasks.filter((t) => t.status !== 'done' && t.status !== 'dropped').length,
    [tasks],
  );

  const filteredTasks = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return tasks.filter((t) => {
      if (kindFilter === 'task' && t.kind !== 'task') return false;
      if (kindFilter === 'commitment' && t.kind !== 'commitment') return false;
      if (
        kindFilter === 'waiting' &&
        !(t.kind === 'commitment' && t.direction === 'owed_to_me')
      ) {
        return false;
      }
      if (priorityFilter !== null && t.priority !== priorityFilter) return false;
      if (projectFilter !== null && t.project_id !== projectFilter) return false;
      if (q) {
        const hay = `${t.title} ${t.notes ?? ''} ${t.counterparty ?? ''} ${t.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, kindFilter, priorityFilter, projectFilter, searchText]);

  const sections = useMemo(() => {
    const buckets: Record<TaskGroupKey, Task[]> = {
      overdue: [],
      today: [],
      upcoming: [],
      later: [],
      no_date: [],
      completed: [],
    };
    const now = new Date();
    for (const task of filteredTasks) {
      buckets[getTaskGroup(task, now, timezone)].push(task);
    }
    return GROUP_ORDER.filter((g) => buckets[g.key].length > 0).map((g) => ({
      key: g.key,
      title: `${g.label} (${buckets[g.key].length})`,
      data: g.key === 'completed' && !showCompleted ? [] : buckets[g.key],
      totalCount: buckets[g.key].length,
    }));
  }, [filteredTasks, showCompleted, timezone]);

  async function handleQuickAdd() {
    if (!parsedPreview) return;
    await createTask.mutateAsync({
      title: parsedPreview.title,
      due_at: parsedPreview.due_at,
      due_is_date_only: parsedPreview.due_is_date_only,
      priority: parsedPreview.priority,
      tags: parsedPreview.tags,
      project_id: parsedPreview.project_id,
      kind: parsedPreview.kind,
      direction: parsedPreview.direction,
      counterparty: parsedPreview.counterparty,
    });
    setQuickInput('');
  }

  async function handleToggleComplete(task: Task) {
    if (task.status === 'done') {
      await updateTask.mutateAsync({ id: task.id, status: 'todo', completed_at: null });
      return;
    }

    const prevStatus = task.status;
    const prevCompletedAt = task.completed_at;
    const result = await completeTask.mutateAsync(task);

    showToast({
      message: result.spawnedNext
        ? `Completed "${task.title}" · Next scheduled`
        : `Completed "${task.title}"`,
      undoLabel: 'Undo',
      onUndo: () => {
        void updateTask.mutateAsync({
          id: task.id,
          status: prevStatus,
          completed_at: prevCompletedAt,
        });
        if (result.spawnedNext) {
          void updateTask.mutateAsync({
            id: result.spawnedNext.id,
            deleted_at: new Date().toISOString(),
          });
        }
      },
    });
  }

  return (
    <ScreenShell edges={['top', 'left', 'right']}>
      <ScreenHeader
        title="Tasks"
        subtitle={`${openCount} open`}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerCta, pressed && styles.headerCtaPressed]}
            onPress={() => {
              setEditingTask(null);
              setModalVisible(true);
            }}
          >
            <Ionicons name="add" size={18} color={colors.ctaText} />
            <Text style={styles.headerCtaText}>New</Text>
          </Pressable>
        }
      />

      {/* Quick-add & search bar */}
      <View style={styles.controlsBox}>
        <View style={styles.quickRow}>
          <TextInput
            style={styles.quickInput}
            value={quickInput}
            onChangeText={setQuickInput}
            placeholder='Quick add: "send deck to Ravi fri 5pm p1"'
            placeholderTextColor={colors.textMuted}
            onSubmitEditing={handleQuickAdd}
          />
          {quickInput.trim() ? (
            <Pressable style={styles.quickAddBtn} onPress={handleQuickAdd}>
              <Ionicons name="arrow-up" size={16} color={colors.ctaText} />
            </Pressable>
          ) : null}
        </View>

        {parsedPreview ? (
          <View style={styles.previewRow}>
            <Text style={styles.previewChip}>P{parsedPreview.priority}</Text>
            {parsedPreview.due_at ? (
              <Text style={styles.previewChip}>
                {formatDateTime(
                  parsedPreview.due_at,
                  parsedPreview.due_is_date_only,
                  timezone,
                )}
              </Text>
            ) : null}
            {parsedPreview.kind === 'commitment' ? (
              <Text style={styles.previewChip}>
                {parsedPreview.direction === 'owed_to_me' ? 'Waiting on' : 'Owed to'}{' '}
                {parsedPreview.counterparty}
              </Text>
            ) : null}
            {parsedPreview.project_id ? (
              <Text style={styles.previewChip}>
                #{projectById.get(parsedPreview.project_id)?.title ?? 'project'}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={15} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Filter tasks or counterparties..."
            placeholderTextColor={colors.textMuted}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterRow}>
          {(
            [
              { k: 'all', label: 'All' },
              { k: 'task', label: 'Tasks' },
              { k: 'commitment', label: 'Commitments' },
              { k: 'waiting', label: 'Waiting On' },
            ] as const
          ).map((f) => (
            <Pressable
              key={f.k}
              style={[styles.chip, kindFilter === f.k && styles.chipActive]}
              onPress={() => setKindFilter(f.k)}
            >
              <Text style={[styles.chipText, kindFilter === f.k && styles.chipTextActive]}>
                {f.label}
              </Text>
            </Pressable>
          ))}
          {([1, 2, 3, 4] as const).map((p) => (
            <Pressable
              key={p}
              style={[styles.chip, priorityFilter === p && styles.chipActive]}
              onPress={() => setPriorityFilter(priorityFilter === p ? null : p)}
            >
              <Text style={[styles.chipText, priorityFilter === p && styles.chipTextActive]}>
                P{p}
              </Text>
            </Pressable>
          ))}
          {projects
            .filter((p) => !p.archived)
            .map((proj) => (
              <Pressable
                key={proj.id}
                style={[styles.chip, projectFilter === proj.id && styles.chipActive]}
                onPress={() =>
                  setProjectFilter(projectFilter === proj.id ? null : proj.id)
                }
              >
                <Text
                  style={[
                    styles.chipText,
                    projectFilter === proj.id && styles.chipTextActive,
                  ]}
                >
                  {proj.title}
                </Text>
              </Pressable>
            ))}
        </ScrollView>
      </View>

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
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
            icon="checkmark-done-outline"
            title="All clear"
            description="Add a quick task above, tap New, or ask the assistant to plan your day."
            actionLabel="New Task"
            onAction={() => {
              setEditingTask(null);
              setModalVisible(true);
            }}
          />
        }
        renderSectionHeader={({ section }) => (
          <Pressable
            style={styles.sectionHeader}
            onPress={() => {
              if (section.key === 'completed') {
                setShowCompleted((prev) => !prev);
              }
            }}
          >
            <Text
              style={[
                styles.sectionTitle,
                section.key === 'overdue' && styles.overdueHeader,
              ]}
            >
              {section.title}
            </Text>
            {section.key === 'completed' ? (
              <Text style={styles.toggleText}>{showCompleted ? 'Hide' : 'Show'}</Text>
            ) : null}
          </Pressable>
        )}
        renderItem={({ item }) => {
          const isDone = item.status === 'done';
          const proj = item.project_id ? projectById.get(item.project_id) : null;
          return (
            <View style={styles.row}>
              <Pressable
                style={[
                  styles.checkbox,
                  { borderColor: PRIORITY_COLORS[item.priority] },
                  isDone && styles.checkboxDone,
                ]}
                onPress={() => void handleToggleComplete(item)}
                hitSlop={8}
              >
                {isDone ? <Ionicons name="checkmark" size={14} color={colors.ctaText} /> : null}
              </Pressable>

              <Pressable
                style={styles.rowBody}
                onPress={() => {
                  setEditingTask(item);
                  setModalVisible(true);
                }}
              >
                <Text style={[styles.rowTitle, isDone && styles.rowTitleDone]}>
                  {item.title}
                </Text>
                <View style={styles.metaRow}>
                  <Text
                    style={[styles.priorityTag, { color: PRIORITY_COLORS[item.priority] }]}
                  >
                    P{item.priority}
                  </Text>
                  {item.due_at ? (
                    <Text style={styles.metaText}>
                      {formatDateTime(item.due_at, item.due_is_date_only, timezone)}
                    </Text>
                  ) : null}
                  {item.kind === 'commitment' ? (
                    <Text style={styles.commitBadge}>
                      {item.direction === 'owed_to_me' ? 'Waiting:' : 'Owed:'}{' '}
                      {item.counterparty ?? ''}
                    </Text>
                  ) : null}
                  {proj ? (
                    <View style={styles.projectPill}>
                      <Ionicons name="folder-outline" size={11} color={colors.textSecondary} />
                      <Text style={styles.projectBadgeText}>{proj.title}</Text>
                    </View>
                  ) : null}
                  {item.recurrence ? (
                    <Ionicons name="repeat-outline" size={13} color={colors.textMuted} />
                  ) : null}
                </View>
              </Pressable>
            </View>
          );
        }}
      />

      <TaskDetailModal
        visible={modalVisible}
        task={editingTask}
        onClose={() => setModalVisible(false)}
      />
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
  controlsBox: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: space.sm,
  },
  quickRow: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 4,
  },
  quickInput: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 8,
  },
  quickAddBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    backgroundColor: colors.ctaBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  previewChip: {
    backgroundColor: colors.accentSoft,
    color: colors.accent,
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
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
  listContent: {
    paddingHorizontal: space.lg,
    paddingBottom: 96,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 8,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  overdueHeader: {
    color: colors.danger,
  },
  toggleText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 13,
    marginBottom: 8,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxDone: {
    backgroundColor: colors.success,
    borderColor: colors.success,
  },
  rowBody: {
    flex: 1,
    gap: 5,
  },
  rowTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  rowTitleDone: {
    color: colors.textMuted,
    textDecorationLine: 'line-through',
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  priorityTag: {
    fontSize: 11,
    fontWeight: '700',
  },
  metaText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  commitBadge: {
    backgroundColor: colors.accentSoft,
    color: colors.accent,
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  projectPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surfaceElevated,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  projectBadgeText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
});
