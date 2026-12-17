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
import type { CalendarEvent, Task } from '@/types/db';

type ViewMode = 'month' | 'week' | 'day';

const DAY_HOURS = Array.from({ length: 18 }, (_, i) => i + 6); // 06:00 - 23:00

function getWeekDates(centerDateKey: string): string[] {
  const [y, m, d] = centerDateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0 Sun .. 6 Sat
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

  // Compute expansion range covering visible month +/- buffer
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
      marks[dateKey].dots.push({ key: 'event', color: '#60A5FA' });
    }
    for (const [dateKey] of tasksByDate) {
      marks[dateKey] = marks[dateKey] ?? { dots: [] };
      marks[dateKey].dots.push({ key: 'task', color: '#34D399' });
    }
    marks[selectedDate] = {
      ...(marks[selectedDate] ?? { dots: [] }),
      selected: true,
      selectedColor: '#1E3A8A',
    };
    return marks;
  }, [occurrencesByDate, tasksByDate, selectedDate]);

  const selectedOccurrences = occurrencesByDate.get(selectedDate) ?? [];
  const selectedTasks = tasksByDate.get(selectedDate) ?? [];
  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);

  return (
    <View style={styles.container}>
      {/* Controls bar */}
      <View style={styles.topBar}>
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
            <Text style={styles.layerText}>Events</Text>
          </Pressable>
          <Pressable
            style={[styles.layerChip, showTasks && styles.layerChipTask]}
            onPress={() => setShowTasks((v) => !v)}
          >
            <Text style={styles.layerText}>Tasks</Text>
          </Pressable>
          <Pressable
            style={styles.addEventBtn}
            onPress={() => {
              setEditingEvent(null);
              setEventModalVisible(true);
            }}
          >
            <Text style={styles.addEventText}>+ Event</Text>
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
              backgroundColor: '#0B0D12',
              calendarBackground: '#131722',
              textSectionTitleColor: '#9CA3AF',
              selectedDayBackgroundColor: '#1E3A8A',
              selectedDayTextColor: '#FFFFFF',
              todayTextColor: '#60A5FA',
              dayTextColor: '#E5E7EB',
              textDisabledColor: '#4B5563',
              monthTextColor: '#F3F4F6',
              arrowColor: '#60A5FA',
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
                  <Text style={styles.weekDayLabel}>{dKey.slice(5)}</Text>
                  <View style={styles.dotRow}>
                    {hasEvt ? <View style={[styles.dot, { backgroundColor: '#60A5FA' }]} /> : null}
                    {hasTsk ? <View style={[styles.dot, { backgroundColor: '#34D399' }]} /> : null}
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
                  style={styles.eventCard}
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
                (o) => !o.event.all_day && Number(formatTimeShort(o.start, timezone).slice(0, 2)) === hour,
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
                        style={styles.eventCard}
                        onPress={() => {
                          setEditingEvent(occ.event);
                          setEventModalVisible(true);
                        }}
                      >
                        <Text style={styles.itemTitle}>{occ.event.title}</Text>
                        <Text style={styles.itemMeta}>
                          {formatTimeShort(occ.start, timezone)} – {formatTimeShort(occ.end, timezone)}
                        </Text>
                      </Pressable>
                    ))}
                    {hourTasks.map((t) => (
                      <Pressable
                        key={t.id}
                        style={styles.taskCard}
                        onPress={() => {
                          setEditingTask(t);
                          setTaskModalVisible(true);
                        }}
                      >
                        <Text style={styles.itemTitle}>✓ {t.title}</Text>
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
              <Text style={styles.emptyCopy}>No events or dated tasks for this day.</Text>
            ) : null}

            {selectedOccurrences.map((occ) => (
              <Pressable
                key={occ.occurrenceKey}
                style={styles.eventCard}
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
                style={styles.taskCard}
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
    gap: 10,
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: '#0B0D12',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1F2636',
    padding: 3,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 7,
  },
  segBtnActive: {
    backgroundColor: '#1E3A8A',
  },
  segText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '700',
  },
  segTextActive: {
    color: '#DBEAFE',
  },
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  layerChip: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  layerChipEvent: {
    borderColor: '#60A5FA',
    backgroundColor: '#172554',
  },
  layerChipTask: {
    borderColor: '#34D399',
    backgroundColor: '#064E3B',
  },
  layerText: {
    color: '#E5E7EB',
    fontSize: 12,
    fontWeight: '600',
  },
  addEventBtn: {
    marginLeft: 'auto',
    backgroundColor: '#60A5FA',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  addEventText: {
    color: '#0B0D12',
    fontSize: 13,
    fontWeight: '700',
  },
  scrollContent: {
    paddingBottom: 90,
  },
  calendar: {
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  weekStrip: {
    flexDirection: 'row',
    padding: 12,
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  weekDay: {
    flex: 1,
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 6,
  },
  weekDayActive: {
    borderColor: '#60A5FA',
    backgroundColor: '#1E3A8A',
  },
  weekDayLabel: {
    color: '#F3F4F6',
    fontSize: 12,
    fontWeight: '600',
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
    padding: 16,
    gap: 10,
  },
  agendaHeading: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  emptyCopy: {
    color: '#6B7280',
    fontSize: 13,
  },
  eventCard: {
    backgroundColor: '#172554',
    borderColor: '#2563EB',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 3,
  },
  eventBadge: {
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '700',
  },
  taskCard: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 3,
  },
  taskBadge: {
    color: '#6EE7B7',
    fontSize: 11,
    fontWeight: '700',
  },
  itemTitle: {
    color: '#F9FAFB',
    fontSize: 14,
    fontWeight: '600',
  },
  itemMeta: {
    color: '#CBD5E1',
    fontSize: 12,
  },
  dayBox: {
    padding: 14,
    gap: 8,
  },
  hourRow: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#1F2636',
    paddingTop: 6,
    minHeight: 44,
    gap: 10,
  },
  hourLabel: {
    color: '#6B7280',
    fontSize: 11,
    width: 44,
  },
  hourSlot: {
    flex: 1,
    gap: 6,
  },
});
