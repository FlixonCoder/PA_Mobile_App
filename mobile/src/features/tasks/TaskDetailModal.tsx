import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTimezone } from '@/api/queries/profile';
import { useProjects } from '@/api/queries/projects';
import {
  useCreateTask,
  useSoftDeleteTask,
  useUpdateTask,
} from '@/api/queries/tasks';
import {
  formatTimeShort,
  localDateTimeToUtcIso,
  toLocalDateKey,
} from '@/lib/dates';
import {
  presetToRRule,
  RECURRENCE_LABELS,
  RecurrencePreset,
  rruleToPreset,
} from '@/lib/recurrence';
import { useUIStore } from '@/store/ui';
import { colors, radius } from '@/theme/tokens';
import type {
  Priority,
  SubtaskItem,
  Task,
  TaskDirection,
  TaskKind,
  TaskStatus,
} from '@/types/db';

interface TaskDetailModalProps {
  visible: boolean;
  task: Task | null;
  defaultProjectId?: string | null;
  onClose: () => void;
}

const PRIORITIES: Priority[] = [1, 2, 3, 4];
const STATUSES: { value: TaskStatus; label: string }[] = [
  { value: 'todo', label: 'To Do' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
  { value: 'dropped', label: 'Dropped' },
];
const RECURRENCE_PRESETS: RecurrencePreset[] = [
  'none',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
];
const REMIND_OPTIONS = [0, 10, 30, 60];

export function TaskDetailModal({
  visible,
  task,
  defaultProjectId = null,
  onClose,
}: TaskDetailModalProps) {
  const timezone = useTimezone();
  const { data: projects = [] } = useProjects();
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();
  const softDeleteTask = useSoftDeleteTask();
  const showToast = useUIStore((s) => s.showToast);
  const insets = useSafeAreaInsets();

  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [kind, setKind] = useState<TaskKind>('task');
  const [direction, setDirection] = useState<TaskDirection>('owed_by_me');
  const [counterparty, setCounterparty] = useState('');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [priority, setPriority] = useState<Priority>(3);
  const [dueDateStr, setDueDateStr] = useState(''); // YYYY-MM-DD
  const [dueTimeStr, setDueTimeStr] = useState(''); // HH:MM
  const [projectId, setProjectId] = useState<string | null>(null);
  const [tagsText, setTagsText] = useState('');
  const [recurrencePreset, setRecurrencePreset] = useState<RecurrencePreset>('none');
  const [remindOffset, setRemindOffset] = useState<number>(0);
  const [subtasks, setSubtasks] = useState<SubtaskItem[]>([]);
  const [newSubtask, setNewSubtask] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setErrorMsg(null);
    setNewSubtask('');
    if (task) {
      setTitle(task.title);
      setNotes(task.notes ?? '');
      setKind(task.kind);
      setDirection(task.direction ?? 'owed_by_me');
      setCounterparty(task.counterparty ?? '');
      setStatus(task.status);
      setPriority(task.priority);
      if (task.due_at) {
        setDueDateStr(toLocalDateKey(task.due_at, timezone));
        setDueTimeStr(task.due_is_date_only ? '' : formatTimeShort(task.due_at, timezone));
      } else {
        setDueDateStr('');
        setDueTimeStr('');
      }
      setProjectId(task.project_id);
      setTagsText(task.tags.join(', '));
      setRecurrencePreset(rruleToPreset(task.recurrence));
      setRemindOffset(task.remind_offsets[0] ?? 0);
      setSubtasks(Array.isArray(task.subtasks) ? task.subtasks : []);
    } else {
      setTitle('');
      setNotes('');
      setKind('task');
      setDirection('owed_by_me');
      setCounterparty('');
      setStatus('todo');
      setPriority(3);
      setDueDateStr('');
      setDueTimeStr('');
      setProjectId(defaultProjectId);
      setTagsText('');
      setRecurrencePreset('none');
      setRemindOffset(0);
      setSubtasks([]);
    }
  }, [visible, task, defaultProjectId, timezone]);

  function handleAddSubtask() {
    const clean = newSubtask.trim();
    if (!clean) return;
    setSubtasks((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, title: clean, done: false },
    ]);
    setNewSubtask('');
  }

  async function handleSave() {
    setErrorMsg(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg('Title is required.');
      return;
    }

    let dueAt: string | null = null;
    let dueIsDateOnly = false;
    const dStr = dueDateStr.trim();
    const tStr = dueTimeStr.trim();
    if (dStr) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
        setErrorMsg('Due date must be YYYY-MM-DD.');
        return;
      }
      if (tStr && !/^\d{2}:\d{2}$/.test(tStr)) {
        setErrorMsg('Due time must be HH:MM (24h).');
        return;
      }
      dueIsDateOnly = !tStr;
      dueAt = localDateTimeToUtcIso(dStr, tStr || null, timezone);
    }

    const tags = tagsText
      .split(',')
      .map((s) => s.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean);

    const payload = {
      title: cleanTitle,
      notes: notes.trim() || null,
      kind,
      direction: kind === 'commitment' ? direction : null,
      counterparty: kind === 'commitment' ? counterparty.trim() || null : null,
      status,
      priority,
      due_at: dueAt,
      due_is_date_only: dueIsDateOnly,
      project_id: projectId,
      tags,
      subtasks,
      recurrence: presetToRRule(recurrencePreset),
      remind_offsets: [remindOffset],
      completed_at:
        status === 'done' ? (task?.completed_at ?? new Date().toISOString()) : null,
    };

    try {
      if (task) {
        await updateTask.mutateAsync({ id: task.id, ...payload });
      } else {
        await createTask.mutateAsync(payload);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save task.');
    }
  }

  async function handleDelete() {
    if (!task) return;
    await softDeleteTask.mutateAsync(task.id);
    onClose();
    showToast({
      message: `Deleted "${task.title}"`,
      undoLabel: 'Undo',
      onUndo: () => {
        void updateTask.mutateAsync({ id: task.id, deleted_at: null });
      },
    });
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior="padding" automaticOffset>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{task ? 'Edit Item' : 'New Task / Commitment'}</Text>
            <Pressable onPress={onClose}>
              <Text style={styles.closeText}>Cancel</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {errorMsg ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            ) : null}

            <Text style={styles.label}>Title</Text>
            <TextInput
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              placeholder="What needs to get done?"
              placeholderTextColor="#6B7280"
            />

            <Text style={styles.label}>Kind</Text>
            <View style={styles.pillRow}>
              {(['task', 'commitment'] as const).map((item) => (
                <Pressable
                  key={item}
                  style={[styles.pill, kind === item && styles.pillActive]}
                  onPress={() => setKind(item)}
                >
                  <Text style={[styles.pillText, kind === item && styles.pillTextActive]}>
                    {item === 'task' ? 'Task' : 'Commitment'}
                  </Text>
                </Pressable>
              ))}
            </View>

            {kind === 'commitment' ? (
              <View style={styles.subCard}>
                <Text style={styles.label}>Direction</Text>
                <View style={styles.pillRow}>
                  <Pressable
                    style={[styles.pill, direction === 'owed_by_me' && styles.pillActive]}
                    onPress={() => setDirection('owed_by_me')}
                  >
                    <Text
                      style={[styles.pillText, direction === 'owed_by_me' && styles.pillTextActive]}
                    >
                      Owed by me
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.pill, direction === 'owed_to_me' && styles.pillActive]}
                    onPress={() => setDirection('owed_to_me')}
                  >
                    <Text
                      style={[styles.pillText, direction === 'owed_to_me' && styles.pillTextActive]}
                    >
                      Owed to me (Waiting)
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.label}>Counterparty</Text>
                <TextInput
                  style={styles.input}
                  value={counterparty}
                  onChangeText={setCounterparty}
                  placeholder="Person or org name"
                  placeholderTextColor="#6B7280"
                />
              </View>
            ) : null}

            <Text style={styles.label}>Priority</Text>
            <View style={styles.pillRow}>
              {PRIORITIES.map((p) => (
                <Pressable
                  key={p}
                  style={[styles.pill, priority === p && styles.pillActive]}
                  onPress={() => setPriority(p)}
                >
                  <Text style={[styles.pillText, priority === p && styles.pillTextActive]}>
                    P{p}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Status</Text>
            <View style={styles.pillRow}>
              {STATUSES.map((s) => (
                <Pressable
                  key={s.value}
                  style={[styles.pill, status === s.value && styles.pillActive]}
                  onPress={() => setStatus(s.value)}
                >
                  <Text style={[styles.pillText, status === s.value && styles.pillTextActive]}>
                    {s.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.twoCol}>
              <View style={styles.col}>
                <Text style={styles.label}>Due Date (YYYY-MM-DD)</Text>
                <TextInput
                  style={styles.input}
                  value={dueDateStr}
                  onChangeText={setDueDateStr}
                  placeholder="2026-12-20"
                  placeholderTextColor="#6B7280"
                />
              </View>
              <View style={styles.col}>
                <Text style={styles.label}>Time (HH:MM)</Text>
                <TextInput
                  style={styles.input}
                  value={dueTimeStr}
                  onChangeText={setDueTimeStr}
                  placeholder="17:00"
                  placeholderTextColor="#6B7280"
                />
              </View>
            </View>

            <Text style={styles.label}>Project</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horiz}>
              <Pressable
                style={[styles.pill, projectId === null && styles.pillActive]}
                onPress={() => setProjectId(null)}
              >
                <Text style={[styles.pillText, projectId === null && styles.pillTextActive]}>
                  None
                </Text>
              </Pressable>
              {projects
                .filter((p) => !p.archived)
                .map((proj) => (
                  <Pressable
                    key={proj.id}
                    style={[styles.pill, projectId === proj.id && styles.pillActive]}
                    onPress={() => setProjectId(proj.id)}
                  >
                    <Text
                      style={[styles.pillText, projectId === proj.id && styles.pillTextActive]}
                    >
                      {proj.icon ? `${proj.icon} ` : ''}
                      {proj.title}
                    </Text>
                  </Pressable>
                ))}
            </ScrollView>

            <Text style={styles.label}>Recurrence</Text>
            <View style={styles.pillRow}>
              {RECURRENCE_PRESETS.map((preset) => (
                <Pressable
                  key={preset}
                  style={[styles.pill, recurrencePreset === preset && styles.pillActive]}
                  onPress={() => setRecurrencePreset(preset)}
                >
                  <Text
                    style={[
                      styles.pillText,
                      recurrencePreset === preset && styles.pillTextActive,
                    ]}
                  >
                    {RECURRENCE_LABELS[preset]}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Reminder Offset</Text>
            <View style={styles.pillRow}>
              {REMIND_OPTIONS.map((mins) => (
                <Pressable
                  key={mins}
                  style={[styles.pill, remindOffset === mins && styles.pillActive]}
                  onPress={() => setRemindOffset(mins)}
                >
                  <Text
                    style={[styles.pillText, remindOffset === mins && styles.pillTextActive]}
                  >
                    {mins === 0 ? 'At due time' : `${mins}m before`}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Tags (comma-separated)</Text>
            <TextInput
              style={styles.input}
              value={tagsText}
              onChangeText={setTagsText}
              placeholder="finance, urgent"
              placeholderTextColor="#6B7280"
            />

            <Text style={styles.label}>Subtasks</Text>
            {subtasks.map((sub) => (
              <View key={sub.id} style={styles.subtaskRow}>
                <Pressable
                  style={[styles.subCheck, sub.done && styles.subCheckDone]}
                  onPress={() =>
                    setSubtasks((prev) =>
                      prev.map((item) =>
                        item.id === sub.id ? { ...item, done: !item.done } : item,
                      ),
                    )
                  }
                >
                  <Text style={styles.subCheckMark}>{sub.done ? '✓' : ''}</Text>
                </Pressable>
                <Text style={[styles.subTitle, sub.done && styles.subTitleDone]}>{sub.title}</Text>
                <Pressable
                  onPress={() =>
                    setSubtasks((prev) => prev.filter((item) => item.id !== sub.id))
                  }
                >
                  <Text style={styles.removeSubText}>✕</Text>
                </Pressable>
              </View>
            ))}
            <View style={styles.subAddRow}>
              <TextInput
                style={[styles.input, styles.subInput]}
                value={newSubtask}
                onChangeText={setNewSubtask}
                placeholder="Add subtask..."
                placeholderTextColor="#6B7280"
                onSubmitEditing={handleAddSubtask}
              />
              <Pressable style={styles.addSubBtn} onPress={handleAddSubtask}>
                <Text style={styles.addSubBtnText}>Add</Text>
              </Pressable>
            </View>

            <Text style={styles.label}>Notes</Text>
            <TextInput
              style={[styles.input, styles.notesInput]}
              value={notes}
              onChangeText={setNotes}
              multiline
              placeholder="Additional context..."
              placeholderTextColor="#6B7280"
            />
          </ScrollView>

          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
            {task ? (
              <Pressable style={styles.deleteBtn} onPress={handleDelete}>
                <Text style={styles.deleteText}>Delete</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.saveBtn} onPress={handleSave}>
              <Text style={styles.saveText}>{task ? 'Save Changes' : 'Create'}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: colors.borderStrong,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
  },
  closeText: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '600',
  },
  body: {
    paddingHorizontal: 20,
  },
  bodyContent: {
    paddingVertical: 16,
    gap: 10,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  input: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  notesInput: {
    minHeight: 76,
    textAlignVertical: 'top',
  },
  subCard: {
    backgroundColor: colors.bgSubtle,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  horiz: {
    flexGrow: 0,
  },
  pill: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 6,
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
    gap: 10,
  },
  col: {
    flex: 1,
    gap: 6,
  },
  subtaskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  subCheck: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subCheckDone: {
    backgroundColor: colors.accent,
  },
  subCheckMark: {
    color: colors.ctaText,
    fontSize: 12,
    fontWeight: '700',
  },
  subTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
  },
  subTitleDone: {
    textDecorationLine: 'line-through',
    color: colors.textMuted,
  },
  removeSubText: {
    color: colors.textMuted,
    fontSize: 14,
    paddingHorizontal: 6,
  },
  subAddRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  subInput: {
    flex: 1,
  },
  addSubBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  addSubBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  errorBox: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  footer: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  deleteBtn: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  deleteText: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '700',
  },
  saveBtn: {
    flex: 1,
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveText: {
    color: colors.ctaText,
    fontSize: 15,
    fontWeight: '700',
  },
});
