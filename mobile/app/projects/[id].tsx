import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useEvents } from '@/api/queries/events';
import { useTimezone } from '@/api/queries/profile';
import {
  useProject,
  useProjectBlocks,
  useUpdateProject,
} from '@/api/queries/projects';
import {
  useCompleteTask,
  useCreateTask,
  useTasks,
  useUpdateTask,
} from '@/api/queries/tasks';
import { BlockEditor } from '@/components/BlockEditor/BlockEditor';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { TaskDetailModal } from '@/features/tasks/TaskDetailModal';
import { formatDateTime } from '@/lib/dates';
import { colors, radius, space } from '@/theme/tokens';
import type { Priority, ProjectStatus, Task } from '@/types/db';

const STATUSES: { value: ProjectStatus; label: string }[] = [
  { value: 'not_started', label: 'Not started' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'done', label: 'Done' },
];
const PRIORITIES: Priority[] = [1, 2, 3, 4];

export default function ProjectDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const projectId = typeof id === 'string' ? id : '';
  const router = useRouter();

  const timezone = useTimezone();
  const { data: project, isLoading: projLoading } = useProject(projectId);
  const { data: blocks = [], isLoading: blocksLoading } = useProjectBlocks(projectId);
  const { data: allTasks = [] } = useTasks();
  const { data: allEvents = [] } = useEvents();
  const updateProject = useUpdateProject();
  const createTask = useCreateTask();
  const completeTask = useCompleteTask();
  const updateTask = useUpdateTask();

  const [title, setTitle] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [showProps, setShowProps] = useState(true);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  const [quickTaskTitle, setQuickTaskTitle] = useState('');
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskModalVisible, setTaskModalVisible] = useState(false);

  const [newLinkLabel, setNewLinkLabel] = useState('');
  const [newLinkUrl, setNewLinkUrl] = useState('');

  useEffect(() => {
    if (!project) return;
    setTitle(project.title);
    setTagsText(project.tags.join(', '));
    setStartDate(project.start_date ?? '');
    setDueDate(project.due_date ?? '');
  }, [project]);

  const linkedTasks = useMemo(
    () => allTasks.filter((t) => t.project_id === projectId),
    [allTasks, projectId],
  );
  const linkedEvents = useMemo(
    () => allEvents.filter((e) => e.project_id === projectId),
    [allEvents, projectId],
  );
  const doneCount = linkedTasks.filter((t) => t.status === 'done').length;
  const pct = linkedTasks.length > 0 ? Math.round((doneCount / linkedTasks.length) * 100) : 0;

  async function saveHeaderPatch(patch: Parameters<typeof updateProject.mutateAsync>[0]) {
    if (!project) return;
    setSaveStatus('saving');
    try {
      await updateProject.mutateAsync(patch);
      setSaveStatus('saved');
    } catch {
      setSaveStatus('idle');
    }
  }

  async function handleQuickAddLinkedTask() {
    const clean = quickTaskTitle.trim();
    if (!clean || !projectId) return;
    await createTask.mutateAsync({
      title: clean,
      project_id: projectId,
    });
    setQuickTaskTitle('');
  }

  async function handleAddLink() {
    if (!project) return;
    const url = newLinkUrl.trim();
    if (!/^https?:\/\//i.test(url)) return;
    const label = newLinkLabel.trim() || url;
    await saveHeaderPatch({
      id: project.id,
      links: [...project.links, { label, url }],
    });
    setNewLinkLabel('');
    setNewLinkUrl('');
  }

  if (projLoading || blocksLoading) {
    return (
      <ScreenShell>
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      </ScreenShell>
    );
  }

  if (!project) {
    return (
      <ScreenShell>
        <ScreenHeader title="Project" showBack />
        <View style={styles.loading}>
          <Text style={styles.notFound}>Project not found.</Text>
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell>
      <ScreenHeader
        title={project.title}
        subtitle={
          saveStatus === 'saving'
            ? 'Saving...'
            : saveStatus === 'saved'
              ? 'Saved'
              : `${doneCount}/${linkedTasks.length} tasks`
        }
        showBack
      />

      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {/* Title & folder badge */}
        <View style={styles.titleRow}>
          <View style={styles.folderBadge}>
            <Ionicons name="folder-outline" size={20} color={colors.accent} />
          </View>
          <TextInput
            style={styles.titleInput}
            value={title}
            onChangeText={setTitle}
            placeholder="Untitled project"
            placeholderTextColor={colors.textMuted}
            onBlur={() => {
              if (title.trim() && title.trim() !== project.title) {
                void saveHeaderPatch({ id: project.id, title: title.trim() });
              }
            }}
          />
        </View>

        {/* Collapsible properties header */}
        <Pressable
          style={styles.sectionToggle}
          onPress={() => setShowProps((v) => !v)}
        >
          <Text style={styles.sectionHeading}>Properties</Text>
          <Text style={styles.toggleLink}>{showProps ? 'Hide' : 'Show'}</Text>
        </Pressable>

        {showProps ? (
          <View style={styles.propsCard}>
            <Text style={styles.propLabel}>Status</Text>
            <View style={styles.pillRow}>
              {STATUSES.map((s) => (
                <Pressable
                  key={s.value}
                  style={[styles.pill, project.status === s.value && styles.pillActive]}
                  onPress={() => void saveHeaderPatch({ id: project.id, status: s.value })}
                >
                  <Text
                    style={[
                      styles.pillText,
                      project.status === s.value && styles.pillTextActive,
                    ]}
                  >
                    {s.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.propLabel}>Priority</Text>
            <View style={styles.pillRow}>
              {PRIORITIES.map((p) => (
                <Pressable
                  key={p}
                  style={[styles.pill, project.priority === p && styles.pillActive]}
                  onPress={() => void saveHeaderPatch({ id: project.id, priority: p })}
                >
                  <Text
                    style={[styles.pillText, project.priority === p && styles.pillTextActive]}
                  >
                    P{p}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.twoCol}>
              <View style={styles.col}>
                <Text style={styles.propLabel}>Start Date</Text>
                <TextInput
                  style={styles.propInput}
                  value={startDate}
                  onChangeText={setStartDate}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#6B7280"
                  onBlur={() => {
                    const val = startDate.trim() || null;
                    if (val === null || /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                      void saveHeaderPatch({ id: project.id, start_date: val });
                    }
                  }}
                />
              </View>
              <View style={styles.col}>
                <Text style={styles.propLabel}>Due Date</Text>
                <TextInput
                  style={styles.propInput}
                  value={dueDate}
                  onChangeText={setDueDate}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#6B7280"
                  onBlur={() => {
                    const val = dueDate.trim() || null;
                    if (val === null || /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                      void saveHeaderPatch({ id: project.id, due_date: val });
                    }
                  }}
                />
              </View>
            </View>

            <Text style={styles.propLabel}>Tags (comma-separated)</Text>
            <TextInput
              style={styles.propInput}
              value={tagsText}
              onChangeText={setTagsText}
              placeholder="q4, launch"
              placeholderTextColor="#6B7280"
              onBlur={() => {
                const parsed = tagsText
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean);
                void saveHeaderPatch({ id: project.id, tags: parsed });
              }}
            />

            <Text style={styles.propLabel}>Links</Text>
            {project.links.map((lnk, idx) => (
              <View key={`${lnk.url}-${idx}`} style={styles.linkRow}>
                <Pressable
                  style={styles.linkAnchor}
                  onPress={() => {
                    if (/^https?:\/\//i.test(lnk.url)) {
                      void Linking.openURL(lnk.url);
                    }
                  }}
                >
                  <Text style={styles.linkText}>↗ {lnk.label}</Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    void saveHeaderPatch({
                      id: project.id,
                      links: project.links.filter((_, i) => i !== idx),
                    })
                  }
                >
                  <Text style={styles.removeText}>✕</Text>
                </Pressable>
              </View>
            ))}
            <View style={styles.twoCol}>
              <TextInput
                style={[styles.propInput, styles.col]}
                value={newLinkLabel}
                onChangeText={setNewLinkLabel}
                placeholder="Label"
                placeholderTextColor="#6B7280"
              />
              <TextInput
                style={[styles.propInput, styles.col]}
                value={newLinkUrl}
                onChangeText={setNewLinkUrl}
                autoCapitalize="none"
                placeholder="https://..."
                placeholderTextColor="#6B7280"
              />
              <Pressable style={styles.smallBtn} onPress={handleAddLink}>
                <Text style={styles.smallBtnText}>Add</Text>
              </Pressable>
            </View>

            <Pressable
              style={styles.archiveBtn}
              onPress={() =>
                void saveHeaderPatch({ id: project.id, archived: !project.archived })
              }
            >
              <Text style={styles.archiveText}>
                {project.archived ? 'Unarchive Project' : 'Archive Project'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* AI Project Actions (PROJ-09) */}
        <View style={styles.aiCard}>
          <Text style={styles.sectionHeading}>Ask Pilot about this project</Text>
          <View style={styles.pillRow}>
            {[
              { label: 'Ask', prefill: '' },
              { label: 'Summarize', prefill: `Summarize project "${project.title}" and current progress.` },
              { label: 'Blockers', prefill: `Identify blockers and risks for project "${project.title}".` },
              { label: 'Next steps', prefill: `Draft concrete next steps for project "${project.title}".` },
            ].map((item) => (
              <Pressable
                key={item.label}
                style={styles.aiPill}
                onPress={() =>
                  router.push({
                    pathname: '/(tabs)/chat',
                    params: {
                      pinnedProjectId: project.id,
                      ...(item.prefill ? { prefill: item.prefill } : {}),
                    },
                  })
                }
              >
                <Text style={styles.aiPillText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Linked tasks + progress bar (PROJ-06) */}
        <View style={styles.tasksCard}>
          <View style={styles.tasksHeader}>
            <Text style={styles.sectionHeading}>
              Linked Tasks ({doneCount}/{linkedTasks.length})
            </Text>
            <Pressable
              onPress={() => {
                setEditingTask(null);
                setTaskModalVisible(true);
              }}
            >
              <Text style={styles.toggleLink}>+ Detailed</Text>
            </Pressable>
          </View>

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${pct}%` }]} />
          </View>

          {linkedTasks.map((t) => {
            const isDone = t.status === 'done';
            return (
              <View key={t.id} style={styles.taskRow}>
                <Pressable
                  style={[styles.taskCheck, isDone && styles.taskCheckDone]}
                  onPress={() => {
                    if (isDone) {
                      void updateTask.mutateAsync({
                        id: t.id,
                        status: 'todo',
                        completed_at: null,
                      });
                    } else {
                      void completeTask.mutateAsync(t);
                    }
                  }}
                >
                  <Text style={styles.checkGlyph}>{isDone ? '✓' : ''}</Text>
                </Pressable>
                <Pressable
                  style={styles.taskTitleWrap}
                  onPress={() => {
                    setEditingTask(t);
                    setTaskModalVisible(true);
                  }}
                >
                  <Text style={[styles.taskTitle, isDone && styles.taskTitleDone]}>
                    {t.title}
                  </Text>
                </Pressable>
              </View>
            );
          })}

          <View style={styles.quickTaskRow}>
            <TextInput
              style={styles.quickTaskInput}
              value={quickTaskTitle}
              onChangeText={setQuickTaskTitle}
              placeholder="Quick add linked task..."
              placeholderTextColor="#6B7280"
              onSubmitEditing={handleQuickAddLinkedTask}
            />
            <Pressable style={styles.smallBtn} onPress={handleQuickAddLinkedTask}>
              <Text style={styles.smallBtnText}>Add</Text>
            </Pressable>
          </View>
        </View>

        {/* Linked events (meetings) */}
        {linkedEvents.length > 0 ? (
          <View style={styles.tasksCard}>
            <Text style={styles.sectionHeading}>
              Linked Events ({linkedEvents.length})
            </Text>
            {linkedEvents.map((ev) => (
              <View key={ev.id} style={styles.eventRow}>
                <Ionicons name="calendar-outline" size={15} color={colors.accent} />
                <View style={styles.taskTitleWrap}>
                  <Text style={styles.taskTitle}>{ev.title}</Text>
                  <Text style={styles.eventMeta}>
                    {formatDateTime(ev.start_at, ev.all_day, timezone)}
                    {ev.location ? ` · ${ev.location}` : ''}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {/* Notion-style block body */}
        <Text style={[styles.sectionHeading, styles.blocksHeading]}>Notes & Blocks</Text>
        <BlockEditor
          projectId={project.id}
          initialBlocks={blocks}
          onSaveStatusChange={setSaveStatus}
        />
      </ScrollView>

      <TaskDetailModal
        visible={taskModalVisible}
        task={editingTask}
        defaultProjectId={project.id}
        onClose={() => setTaskModalVisible(false)}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  notFound: {
    color: colors.text,
    fontSize: 16,
  },
  scrollContent: {
    padding: space.lg,
    paddingBottom: 90,
    gap: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  folderBadge: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleInput: {
    flex: 1,
    color: colors.text,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.35,
  },
  sectionToggle: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionHeading: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  toggleLink: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  propsCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: 14,
    gap: 10,
  },
  propLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  pillActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  pillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  pillTextActive: {
    color: colors.accent,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  col: {
    flex: 1,
    gap: 4,
  },
  propInput: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.sm,
    color: colors.text,
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  linkAnchor: {
    flex: 1,
  },
  linkText: {
    color: colors.accent,
    fontSize: 13,
  },
  removeText: {
    color: colors.textMuted,
    fontSize: 13,
    paddingHorizontal: 8,
  },
  smallBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  smallBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  archiveBtn: {
    marginTop: 4,
    paddingVertical: 9,
    alignItems: 'center',
    borderRadius: radius.sm,
    backgroundColor: colors.bgSubtle,
  },
  archiveText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  tasksCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: 14,
    gap: 10,
  },
  tasksHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.accent,
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  eventRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  eventMeta: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 1,
  },
  taskCheck: {
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskCheckDone: {
    backgroundColor: colors.success,
    borderColor: colors.success,
  },
  checkGlyph: {
    color: colors.ctaText,
    fontSize: 12,
    fontWeight: '800',
  },
  taskTitleWrap: {
    flex: 1,
  },
  taskTitle: {
    color: colors.text,
    fontSize: 14,
  },
  taskTitleDone: {
    color: colors.textMuted,
    textDecorationLine: 'line-through',
  },
  quickTaskRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickTaskInput: {
    flex: 1,
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.sm,
    color: colors.text,
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  blocksHeading: {
    marginTop: 4,
  },
  aiCard: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 14,
    gap: 10,
  },
  aiPill: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  aiPillText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
});
