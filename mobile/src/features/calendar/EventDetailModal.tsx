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

import { Toggle } from '@/components/ui/Kit';
import {
  useCreateEvent,
  useSoftDeleteEvent,
  useUpdateEvent,
} from '@/api/queries/events';
import { useTimezone } from '@/api/queries/profile';
import { useProjects } from '@/api/queries/projects';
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
import type { CalendarEvent } from '@/types/db';

interface EventDetailModalProps {
  visible: boolean;
  event: CalendarEvent | null;
  defaultDateKey: string;
  onClose: () => void;
}

const RECURRENCE_PRESETS: RecurrencePreset[] = [
  'none',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
];
const REMIND_OPTIONS = [0, 10, 30, 60];

export function EventDetailModal({
  visible,
  event,
  defaultDateKey,
  onClose,
}: EventDetailModalProps) {
  const timezone = useTimezone();
  const { data: projects = [] } = useProjects();
  const createEvent = useCreateEvent();
  const updateEvent = useUpdateEvent();
  const softDeleteEvent = useSoftDeleteEvent();
  const showToast = useUIStore((s) => s.showToast);
  const insets = useSafeAreaInsets();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [startDateStr, setStartDateStr] = useState(defaultDateKey);
  const [startTimeStr, setStartTimeStr] = useState('09:00');
  const [endDateStr, setEndDateStr] = useState(defaultDateKey);
  const [endTimeStr, setEndTimeStr] = useState('10:00');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [recurrencePreset, setRecurrencePreset] = useState<RecurrencePreset>('none');
  const [remindOffset, setRemindOffset] = useState<number>(10);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setErrorMsg(null);
    if (event) {
      setTitle(event.title);
      setDescription(event.description ?? '');
      setLocation(event.location ?? '');
      setAllDay(event.all_day);
      setStartDateStr(toLocalDateKey(event.start_at, timezone));
      setStartTimeStr(event.all_day ? '00:00' : formatTimeShort(event.start_at, timezone));
      setEndDateStr(toLocalDateKey(event.end_at, timezone));
      setEndTimeStr(event.all_day ? '23:59' : formatTimeShort(event.end_at, timezone));
      setProjectId(event.project_id);
      setRecurrencePreset(rruleToPreset(event.recurrence));
      setRemindOffset(event.remind_offsets[0] ?? 10);
    } else {
      setTitle('');
      setDescription('');
      setLocation('');
      setAllDay(false);
      setStartDateStr(defaultDateKey);
      setStartTimeStr('09:00');
      setEndDateStr(defaultDateKey);
      setEndTimeStr('10:00');
      setProjectId(null);
      setRecurrencePreset('none');
      setRemindOffset(10);
    }
  }, [visible, event, defaultDateKey, timezone]);

  async function handleSave() {
    setErrorMsg(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg('Title is required.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endDateStr)) {
      setErrorMsg('Dates must be YYYY-MM-DD.');
      return;
    }
    if (!allDay && (!/^\d{2}:\d{2}$/.test(startTimeStr) || !/^\d{2}:\d{2}$/.test(endTimeStr))) {
      setErrorMsg('Times must be HH:MM (24h).');
      return;
    }

    const startAt = localDateTimeToUtcIso(
      startDateStr,
      allDay ? '00:00' : startTimeStr,
      timezone,
    );
    const endAt = localDateTimeToUtcIso(
      endDateStr,
      allDay ? '23:59' : endTimeStr,
      timezone,
    );
    if (new Date(endAt).getTime() < new Date(startAt).getTime()) {
      setErrorMsg('End time must be after start time.');
      return;
    }

    const payload = {
      title: cleanTitle,
      description: description.trim() || null,
      location: location.trim() || null,
      all_day: allDay,
      start_at: startAt,
      end_at: endAt,
      project_id: projectId,
      recurrence: presetToRRule(recurrencePreset),
      remind_offsets: [remindOffset],
    };

    try {
      if (event) {
        await updateEvent.mutateAsync({ id: event.id, ...payload });
      } else {
        await createEvent.mutateAsync(payload);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save event.');
    }
  }

  async function handleDelete() {
    if (!event) return;
    await softDeleteEvent.mutateAsync(event.id);
    onClose();
    showToast({
      message: `Removed event "${event.title}"`,
      undoLabel: 'Undo',
      onUndo: () => {
        void updateEvent.mutateAsync({ id: event.id, deleted_at: null });
      },
    });
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior="padding" automaticOffset>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{event ? 'Edit Event' : 'New Event'}</Text>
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
              placeholder="Meeting, deep work, appointment..."
              placeholderTextColor="#6B7280"
            />

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>All-day event</Text>
              <Toggle value={allDay} onValueChange={setAllDay} />
            </View>

            <View style={styles.twoCol}>
              <View style={styles.col}>
                <Text style={styles.label}>Start Date</Text>
                <TextInput
                  style={styles.input}
                  value={startDateStr}
                  onChangeText={setStartDateStr}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#6B7280"
                />
              </View>
              {!allDay ? (
                <View style={styles.col}>
                  <Text style={styles.label}>Start Time</Text>
                  <TextInput
                    style={styles.input}
                    value={startTimeStr}
                    onChangeText={setStartTimeStr}
                    placeholder="09:00"
                    placeholderTextColor="#6B7280"
                  />
                </View>
              ) : null}
            </View>

            <View style={styles.twoCol}>
              <View style={styles.col}>
                <Text style={styles.label}>End Date</Text>
                <TextInput
                  style={styles.input}
                  value={endDateStr}
                  onChangeText={setEndDateStr}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#6B7280"
                />
              </View>
              {!allDay ? (
                <View style={styles.col}>
                  <Text style={styles.label}>End Time</Text>
                  <TextInput
                    style={styles.input}
                    value={endTimeStr}
                    onChangeText={setEndTimeStr}
                    placeholder="10:00"
                    placeholderTextColor="#6B7280"
                  />
                </View>
              ) : null}
            </View>

            <Text style={styles.label}>Location</Text>
            <TextInput
              style={styles.input}
              value={location}
              onChangeText={setLocation}
              placeholder="Room, address, or link"
              placeholderTextColor="#6B7280"
            />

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

            <Text style={styles.label}>Reminder</Text>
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
                    {mins === 0 ? 'At start' : `${mins}m before`}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Description</Text>
            <TextInput
              style={[styles.input, styles.notesInput]}
              value={description}
              onChangeText={setDescription}
              multiline
              placeholder="Notes or agenda..."
              placeholderTextColor="#6B7280"
            />
          </ScrollView>

          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
            {event ? (
              <Pressable style={styles.deleteBtn} onPress={handleDelete}>
                <Text style={styles.deleteText}>Delete</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.saveBtn} onPress={handleSave}>
              <Text style={styles.saveText}>{event ? 'Save Changes' : 'Create Event'}</Text>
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
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  switchLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10,
  },
  col: {
    flex: 1,
    gap: 6,
  },
  horiz: {
    flexGrow: 0,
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
