import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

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
import { TaskDetailModal } from '@/features/tasks/TaskDetailModal';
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

  const { data: project, isLoading: projLoading } = useProject(projectId);
  const { data: blocks = [], isLoading: blocksLoading } = useProjectBlocks(projectId);
  const { data: allTasks = [] } = useTasks();
  const updateProject = useUpdateProject();
  const createTask = useCreateTask();
  const completeTask = useCompleteTask();
  const updateTask = useUpdateTask();

  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState('📌');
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
    setIcon(project.icon ?? '📌');
    setTagsText(project.tags.join(', '));
    setStartDate(project.start_date ?? '');
    setDueDate(project.due_date ?? '');
  }, [project]);

  const linkedTasks = useMemo(
    () => allTasks.filter((t) => t.project_id === projectId),
    [allTasks, projectId],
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
      <SafeAreaView style={styles.loading}>
        <ActivityIndicator size="large" color="#60A5FA" />
      </SafeAreaView>
    );
  }

  if (!project) {
    return (
      <SafeAreaView style={styles.loading}>
        <Text style={styles.notFound}>Project not found.</Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>Go back</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      {/* Top nav bar */}
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>← Projects</Text>
        </Pressable>
        <Text style={styles.saveBadge}>
          {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : ''}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Emoji + Title */}
        <View style={styles.titleRow}>
          <TextInput
            style={styles.iconInput}
            value={icon}
            onChangeText={setIcon}
            maxLength={4}
            onBlur={() => {
              if (icon !== (project.icon ?? '')) {
                void saveHeaderPatch({ id: project.id, icon: icon.trim() || null });
              }
            }}
          />
          <TextInput
            style={styles.titleInput}
            value={title}
            onChangeText={setTitle}
            placeholder="Untitled project"
            placeholderTextColor="#6B7280"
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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  loading: {
    flex: 1,
    backgroundColor: '#0B0D12',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  notFound: {
    color: '#F3F4F6',
    fontSize: 16,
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
  saveBadge: {
    color: '#9CA3AF',
    fontSize: 12,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 90,
    gap: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconInput: {
    width: 46,
    height: 46,
    borderRadius: 10,
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    color: '#F9FAFB',
    fontSize: 22,
    textAlign: 'center',
  },
  titleInput: {
    flex: 1,
    color: '#F9FAFB',
    fontSize: 22,
    fontWeight: '800',
  },
  sectionToggle: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionHeading: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  toggleLink: {
    color: '#60A5FA',
    fontSize: 12,
    fontWeight: '600',
  },
  propsCard: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  propLabel: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  pillActive: {
    backgroundColor: '#1E3A8A',
    borderColor: '#60A5FA',
  },
  pillText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  pillTextActive: {
    color: '#DBEAFE',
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
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 8,
    color: '#F3F4F6',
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
    color: '#93C5FD',
    fontSize: 13,
  },
  removeText: {
    color: '#9CA3AF',
    fontSize: 13,
    paddingHorizontal: 8,
  },
  smallBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  smallBtnText: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '600',
  },
  archiveBtn: {
    marginTop: 4,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
    backgroundColor: '#0F131C',
  },
  archiveText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  tasksCard: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  tasksHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#1F2636',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#34D399',
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  taskCheck: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#60A5FA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskCheckDone: {
    backgroundColor: '#34D399',
    borderColor: '#34D399',
  },
  checkGlyph: {
    color: '#0B0D12',
    fontSize: 12,
    fontWeight: '800',
  },
  taskTitleWrap: {
    flex: 1,
  },
  taskTitle: {
    color: '#F3F4F6',
    fontSize: 14,
  },
  taskTitleDone: {
    color: '#6B7280',
    textDecorationLine: 'line-through',
  },
  quickTaskRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickTaskInput: {
    flex: 1,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 8,
    color: '#F3F4F6',
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  blocksHeading: {
    marginTop: 4,
  },
  aiCard: {
    backgroundColor: '#131722',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  aiPill: {
    backgroundColor: '#172033',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  aiPillText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
  },
});
