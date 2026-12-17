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
import { TaskDetailModal } from '@/features/tasks/TaskDetailModal';
import {
  formatDateTime,
  getTaskGroup,
  parseQuickAdd,
  TaskGroupKey,
} from '@/lib/dates';
import { useUIStore } from '@/store/ui';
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
  1: '#F87171',
  2: '#FBBF24',
  3: '#60A5FA',
  4: '#6B7280',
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
        ? `Completed "${task.title}" · Next occurrence scheduled`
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
    <View style={styles.container}>
      {/* Quick-add bar */}
      <View style={styles.quickBox}>
        <View style={styles.quickRow}>
          <TextInput
            style={styles.quickInput}
            value={quickInput}
            onChangeText={setQuickInput}
            placeholder='Quick add: "send report to Ravi fri 5pm p1"'
            placeholderTextColor="#6B7280"
            onSubmitEditing={handleQuickAdd}
          />
          <Pressable
            style={[styles.quickBtn, !quickInput.trim() && styles.quickBtnDisabled]}
            onPress={handleQuickAdd}
            disabled={!quickInput.trim()}
          >
            <Text style={styles.quickBtnText}>Add</Text>
          </Pressable>
          <Pressable
            style={styles.detailBtn}
            onPress={() => {
              setEditingTask(null);
              setModalVisible(true);
            }}
          >
            <Text style={styles.detailBtnText}>+</Text>
          </Pressable>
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
            {parsedPreview.tags.map((tag) => (
              <Text key={tag} style={styles.previewChip}>
                #{tag}
              </Text>
            ))}
          </View>
        ) : null}
      </View>

      {/* Search + filters */}
      <View style={styles.filtersBox}>
        <TextInput
          style={styles.searchInput}
          value={searchText}
          onChangeText={setSearchText}
          placeholder="Search tasks, commitments, counterparties..."
          placeholderTextColor="#6B7280"
        />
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
                  {proj.icon ? `${proj.icon} ` : ''}
                  {proj.title}
                </Text>
              </Pressable>
            ))}
        </ScrollView>
      </View>

      {/* Grouped list */}
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={isLoading} onRefresh={() => void refetch()} />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>Nothing here yet</Text>
            <Text style={styles.emptyCopy}>
              Use the quick-add bar above or tap + to add a task or commitment.
            </Text>
          </View>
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
              >
                <Text style={styles.checkMark}>{isDone ? '✓' : ''}</Text>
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
                      {item.direction === 'owed_to_me' ? '← Waiting' : '→ Owed'}{' '}
                      {item.counterparty ?? ''}
                    </Text>
                  ) : null}
                  {proj ? (
                    <Text style={styles.projectBadge}>
                      {proj.icon ? `${proj.icon} ` : ''}
                      {proj.title}
                    </Text>
                  ) : null}
                  {item.recurrence ? <Text style={styles.metaText}>↻</Text> : null}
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  quickBox: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    backgroundColor: '#0F131C',
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
    gap: 8,
  },
  quickRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  quickInput: {
    flex: 1,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F9FAFB',
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  quickBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  quickBtnDisabled: {
    opacity: 0.45,
  },
  quickBtnText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
  detailBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 10,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailBtnText: {
    color: '#93C5FD',
    fontSize: 20,
    fontWeight: '700',
  },
  previewRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  previewChip: {
    backgroundColor: '#172033',
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  filtersBox: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  searchInput: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F3F4F6',
    fontSize: 13,
    paddingHorizontal: 12,
    paddingVertical: 8,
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
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 96,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 16,
    paddingBottom: 8,
  },
  sectionTitle: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  overdueHeader: {
    color: '#F87171',
  },
  toggleText: {
    color: '#60A5FA',
    fontSize: 12,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  checkboxDone: {
    backgroundColor: '#34D399',
    borderColor: '#34D399',
  },
  checkMark: {
    color: '#0B0D12',
    fontSize: 13,
    fontWeight: '800',
  },
  rowBody: {
    flex: 1,
    gap: 4,
  },
  rowTitle: {
    color: '#F3F4F6',
    fontSize: 15,
    fontWeight: '600',
  },
  rowTitleDone: {
    color: '#6B7280',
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
    color: '#9CA3AF',
    fontSize: 12,
  },
  commitBadge: {
    backgroundColor: '#2E1E0F',
    color: '#FBBF24',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  projectBadge: {
    backgroundColor: '#172033',
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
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
});
