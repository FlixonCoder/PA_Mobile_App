import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Calendar, DateData } from 'react-native-calendars';

import { useEvents } from '@/api/queries/events';
import { useTimezone } from '@/api/queries/profile';
import { useTasks } from '@/api/queries/tasks';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { EventDetailModal } from '@/features/calendar/EventDetailModal';
import { TaskDetailModal } from '@/features/tasks/TaskDetailModal';
import {
  addDaysToDateKey,
  formatTimeShort,
  localDateTimeToUtcIso,
  toLocalDateKey,
} from '@/lib/dates';
import { ExpandedEventOccurrence, expandEventOccurrences } from '@/lib/recurrence';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { CalendarEvent, Task } from '@/types/db';

type ViewMode = 'month' | 'week' | 'day';

const DAY_HOURS = Array.from({ length: 18 }, (_, i) => i + 6);

function getWeekDates(centerDateKey: string): string[] {
  const [y, m, d] = centerDateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay();
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return Array.from({ length: 7 }, (_, i) =>
    addDaysToDateKey(centerDateKey, mondayOffset + i),
  );
}

export default function CalendarScreen() {
  const timezone = useTimezone();
  const { data: events = [], isLoading: eventsLoading, refetch: refetchEvents } = useEvents();
  const { data: tasks = [], refetch: refetchTasks } = useTasks();

  const selectedDate = useUIStore((s) => s.selectedCalendarDate);
  const setSelectedDate = useUIStore((s) => s.setSelectedCalendarDate);

  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [showEvents, setShowEvents] = useState(true);
  const [showTasks, setShowTasks] = useState(true);

  const [eventModalVisible, setEventModalVisible] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskModalVisible, setTaskModalVisible] = useState(false);

  const rangeBounds = useMemo(() => {
    const startKey = addDaysToDateKey(selectedDate, -35);
    const endKey = addDaysToDateKey(selectedDate, 45);
    return {
      start: new Date(localDateTimeToUtcIso(startKey, '00:00', timezone)),
      end: new Date(localDateTimeToUtcIso(endKey, '23:59', timezone)),
    };
  }, [selectedDate, timezone]);

  const occurrencesByDate = useMemo(() => {
    const map = new Map<string, ExpandedEventOccurrence[]>();
    if (!showEvents) return map;
    for (const evt of events) {
      const occs = expandEventOccurrences(evt, rangeBounds.start, rangeBounds.end);
      for (const occ of occs) {
        const key = toLocalDateKey(occ.start, timezone);
        const list = map.get(key) ?? [];
        list.push(occ);
        map.set(key, list);
      }
    }
    for (const [, list] of map) {
      list.sort((a, b) => a.start.getTime() - b.start.getTime());
    }
    return map;
  }, [events, rangeBounds, showEvents, timezone]);

  const tasksByDate = useMemo(() => {
    const map = new Map<string, Task[]>();
    if (!showTasks) return map;
    for (const t of tasks) {
      if (!t.due_at || t.status === 'done' || t.status === 'dropped') continue;
      const key = toLocalDateKey(t.due_at, timezone);
      const list = map.get(key) ?? [];
      list.push(t);
      map.set(key, list);
    }
    return map;
  }, [tasks, showTasks, timezone]);

  const markedDates = useMemo(() => {
    const marks: Record<
      string,
      { dots: { key: string; color: string }[]; selected?: boolean; selectedColor?: string }
    > = {};

    for (const [dateKey] of occurrencesByDate) {
      marks[dateKey] = marks[dateKey] ?? { dots: [] };
      marks[dateKey].dots.push({ key: 'event', color: colors.accent });
    }
    for (const [dateKey] of tasksByDate) {
      marks[dateKey] = marks[dateKey] ?? { dots: [] };
      marks[dateKey].dots.push({ key: 'task', color: colors.success });
    }
    marks[selectedDate] = {
      ...(marks[selectedDate] ?? { dots: [] }),
      selected: true,
      selectedColor: colors.accent,
    };
    return marks;
  }, [occurrencesByDate, tasksByDate, selectedDate]);

  const selectedOccurrences = occurrencesByDate.get(selectedDate) ?? [];
  const selectedTasks = tasksByDate.get(selectedDate) ?? [];
  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);

  return (
    <ScreenShell edges={['top', 'left', 'right']}>
      <ScreenHeader
        title="Calendar"
        subtitle={timezone}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerCta, pressed && styles.headerCtaPressed]}
            onPress={() => {
              setEditingEvent(null);
              setEventModalVisible(true);
            }}
          >
            <Ionicons name="add" size={18} color={colors.ctaText} />
            <Text style={styles.headerCtaText}>Event</Text>
          </Pressable>
        }
      />

      <View style={styles.controlsBar}>
        <View style={styles.segmented}>
          {(['month', 'week', 'day'] as const).map((mode) => (
            <Pressable
              key={mode}
              style={[styles.segBtn, viewMode === mode && styles.segBtnActive]}
              onPress={() => setViewMode(mode)}
            >
              <Text style={[styles.segText, viewMode === mode && styles.segTextActive]}>
                {mode.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.layerRow}>
          <Pressable
            style={[styles.layerChip, showEvents && styles.layerChipEvent]}
            onPress={() => setShowEvents((v) => !v)}
          >
            <View style={[styles.dotLegend, { backgroundColor: colors.accent }]} />
            <Text style={styles.layerText}>Events</Text>
          </Pressable>
          <Pressable
            style={[styles.layerChip, showTasks && styles.layerChipTask]}
            onPress={() => setShowTasks((v) => !v)}
          >
            <View style={[styles.dotLegend, { backgroundColor: colors.success }]} />
            <Text style={styles.layerText}>Tasks</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={eventsLoading}
            onRefresh={() => {
              void refetchEvents();
              void refetchTasks();
            }}
            tintColor={colors.accent}
          />
        }
        contentContainerStyle={styles.scrollContent}
      >
        {viewMode === 'month' ? (
          <Calendar
            current={selectedDate}
            onDayPress={(day: DateData) => setSelectedDate(day.dateString)}
            markingType="multi-dot"
            markedDates={markedDates}
            theme={{
              backgroundColor: colors.bg,
              calendarBackground: colors.bgSubtle,
              textSectionTitleColor: colors.textMuted,
              selectedDayBackgroundColor: colors.accent,
              selectedDayTextColor: colors.ctaText,
              todayTextColor: colors.accent,
              dayTextColor: colors.text,
              textDisabledColor: colors.textMuted,
              monthTextColor: colors.text,
              arrowColor: colors.accent,
            }}
            style={styles.calendar}
          />
        ) : null}

        {viewMode === 'week' ? (
          <View style={styles.weekStrip}>
            {weekDates.map((dKey) => {
              const hasEvt = (occurrencesByDate.get(dKey)?.length ?? 0) > 0;
              const hasTsk = (tasksByDate.get(dKey)?.length ?? 0) > 0;
              const isSelected = dKey === selectedDate;
              return (
                <Pressable
                  key={dKey}
                  style={[styles.weekDay, isSelected && styles.weekDayActive]}
                  onPress={() => setSelectedDate(dKey)}
                >
                  <Text style={[styles.weekDayLabel, isSelected && styles.weekDayLabelActive]}>
                    {dKey.slice(5)}
                  </Text>
                  <View style={styles.dotRow}>
                    {hasEvt ? (
                      <View
                        style={[
                          styles.dot,
                          { backgroundColor: isSelected ? colors.ctaText : colors.accent },
                        ]}
                      />
                    ) : null}
                    {hasTsk ? <View style={[styles.dot, { backgroundColor: colors.success }]} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {viewMode === 'day' ? (
          <View style={styles.dayBox}>
            <Text style={styles.agendaHeading}>Day Timeline · {selectedDate}</Text>
            {selectedOccurrences
              .filter((o) => o.event.all_day)
              .map((occ) => (
                <Pressable
                  key={occ.occurrenceKey}
                  style={styles.eventRow}
                  onPress={() => {
                    setEditingEvent(occ.event);
                    setEventModalVisible(true);
                  }}
                >
                  <Text style={styles.eventBadge}>ALL DAY</Text>
                  <Text style={styles.itemTitle}>{occ.event.title}</Text>
                </Pressable>
              ))}

            {DAY_HOURS.map((hour) => {
              const hourStr = String(hour).padStart(2, '0');
              const hourEvents = selectedOccurrences.filter(
                (o) =>
                  !o.event.all_day &&
                  Number(formatTimeShort(o.start, timezone).slice(0, 2)) === hour,
              );
              const hourTasks = selectedTasks.filter(
                (t) =>
                  !t.due_is_date_only &&
                  t.due_at &&
                  Number(formatTimeShort(t.due_at, timezone).slice(0, 2)) === hour,
              );

              return (
                <View key={hour} style={styles.hourRow}>
                  <Text style={styles.hourLabel}>{hourStr}:00</Text>
                  <View style={styles.hourSlot}>
                    {hourEvents.map((occ) => (
                      <Pressable
                        key={occ.occurrenceKey}
                        style={styles.eventRow}
                        onPress={() => {
                          setEditingEvent(occ.event);
                          setEventModalVisible(true);
                        }}
                      >
                        <Text style={styles.itemTitle}>{occ.event.title}</Text>
                        <Text style={styles.itemMeta}>
                          {formatTimeShort(occ.start, timezone)} –{' '}
                          {formatTimeShort(occ.end, timezone)}
                        </Text>
                      </Pressable>
                    ))}
                    {hourTasks.map((t) => (
                      <Pressable
                        key={t.id}
                        style={styles.taskRow}
                        onPress={() => {
                          setEditingTask(t);
                          setTaskModalVisible(true);
                        }}
                      >
                        <Text style={styles.itemTitle}>{t.title}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        ) : (
          <View style={styles.agendaBox}>
            <Text style={styles.agendaHeading}>Agenda · {selectedDate}</Text>
            {selectedOccurrences.length === 0 && selectedTasks.length === 0 ? (
              <Text style={styles.emptyCopy}>No events or dated tasks scheduled.</Text>
            ) : null}

            {selectedOccurrences.map((occ) => (
              <Pressable
                key={occ.occurrenceKey}
                style={styles.eventRow}
                onPress={() => {
                  setEditingEvent(occ.event);
                  setEventModalVisible(true);
                }}
              >
                <Text style={styles.eventBadge}>
                  {occ.event.all_day
                    ? 'ALL DAY'
                    : `${formatTimeShort(occ.start, timezone)} – ${formatTimeShort(occ.end, timezone)}`}
                </Text>
                <Text style={styles.itemTitle}>{occ.event.title}</Text>
                {occ.event.location ? (
                  <Text style={styles.itemMeta}>{occ.event.location}</Text>
                ) : null}
              </Pressable>
            ))}

            {selectedTasks.map((t) => (
              <Pressable
                key={t.id}
                style={styles.taskRow}
                onPress={() => {
                  setEditingTask(t);
                  setTaskModalVisible(true);
                }}
              >
                <Text style={styles.taskBadge}>
                  TASK · P{t.priority}
                  {!t.due_is_date_only && t.due_at
                    ? ` · ${formatTimeShort(t.due_at, timezone)}`
                    : ''}
                </Text>
                <Text style={styles.itemTitle}>{t.title}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>

      <EventDetailModal
        visible={eventModalVisible}
        event={editingEvent}
        defaultDateKey={selectedDate}
        onClose={() => setEventModalVisible(false)}
      />

      <TaskDetailModal
        visible={taskModalVisible}
        task={editingTask}
        onClose={() => setTaskModalVisible(false)}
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
  controlsBar: {
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.sm,
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: colors.bgSubtle,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 9,
  },
  segBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  segTextActive: {
    color: colors.text,
  },
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  layerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  layerChipEvent: {
    borderColor: colors.accentBorder,
    backgroundColor: colors.accentSoft,
  },
  layerChipTask: {
    borderColor: 'rgba(52, 211, 153, 0.35)',
    backgroundColor: colors.successSoft,
  },
  dotLegend: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  layerText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  scrollContent: {
    paddingBottom: 96,
  },
  calendar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  weekStrip: {
    flexDirection: 'row',
    padding: space.md,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  weekDay: {
    flex: 1,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 6,
  },
  weekDayActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  weekDayLabel: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  weekDayLabelActive: {
    color: colors.ctaText,
  },
  dotRow: {
    flexDirection: 'row',
    gap: 4,
    height: 6,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  agendaBox: {
    padding: space.lg,
    gap: space.sm,
  },
  agendaHeading: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  emptyCopy: {
    color: colors.textMuted,
    fontSize: 13,
  },
  eventRow: {
    backgroundColor: colors.surface,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 13,
    gap: 3,
  },
  eventBadge: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  taskRow: {
    backgroundColor: colors.surface,
    borderColor: 'rgba(52, 211, 153, 0.3)',
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 13,
    gap: 3,
  },
  taskBadge: {
    color: colors.success,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  itemTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  itemMeta: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  dayBox: {
    padding: space.lg,
    gap: 8,
  },
  hourRow: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 6,
    minHeight: 44,
    gap: 10,
  },
  hourLabel: {
    color: colors.textMuted,
    fontSize: 11,
    width: 44,
  },
  hourSlot: {
    flex: 1,
    gap: 6,
  },
});
