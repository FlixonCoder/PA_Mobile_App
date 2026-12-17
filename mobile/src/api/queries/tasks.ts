import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/api/supabase';
import {
  enqueueOfflineMutation,
  getOfflineMutations,
  isLikelyNetworkError,
  setOfflineMutations,
} from '@/lib/queryPersistence';
import { computeNextTaskDue } from '@/lib/recurrence';
import type { Priority, SubtaskItem, Task, TaskDirection, TaskKind, TaskStatus } from '@/types/db';

export const TASKS_QUERY_KEY = ['tasks'] as const;
export const DELETED_TASKS_QUERY_KEY = ['tasks', 'deleted'] as const;

export interface CreateTaskInput {
  title: string;
  notes?: string | null;
  project_id?: string | null;
  kind?: TaskKind;
  direction?: TaskDirection | null;
  counterparty?: string | null;
  status?: TaskStatus;
  priority?: Priority;
  due_at?: string | null;
  due_is_date_only?: boolean;
  scheduled_start?: string | null;
  scheduled_end?: string | null;
  tags?: string[];
  subtasks?: SubtaskItem[];
  recurrence?: string | null;
  remind_offsets?: number[];
}

export interface UpdateTaskInput extends Partial<CreateTaskInput> {
  id: string;
  completed_at?: string | null;
  deleted_at?: string | null;
}

export function useTasks() {
  return useQuery({
    queryKey: TASKS_QUERY_KEY,
    queryFn: async (): Promise<Task[]> => {
      const { data, error } = await supabase
        .from('tasks')
        .select('*')
        .is('deleted_at', null)
        .order('priority', { ascending: true })
        .order('due_at', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as Task[];
    },
  });
}

export function useDeletedTasks() {
  return useQuery({
    queryKey: DELETED_TASKS_QUERY_KEY,
    queryFn: async (): Promise<Task[]> => {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from('tasks')
        .select('*')
        .not('deleted_at', 'is', null)
        .gte('deleted_at', cutoff)
        .order('deleted_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as Task[];
    },
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateTaskInput): Promise<Task> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error('Not authenticated');

      const rowPayload = {
        user_id: userId,
        title: input.title,
        notes: input.notes ?? null,
        project_id: input.project_id ?? null,
        kind: input.kind ?? 'task',
        direction: input.direction ?? null,
        counterparty: input.counterparty ?? null,
        status: input.status ?? 'todo',
        priority: input.priority ?? 3,
        due_at: input.due_at ?? null,
        due_is_date_only: input.due_is_date_only ?? false,
        scheduled_start: input.scheduled_start ?? null,
        scheduled_end: input.scheduled_end ?? null,
        tags: input.tags ?? [],
        subtasks: input.subtasks ?? [],
        recurrence: input.recurrence ?? null,
        remind_offsets: input.remind_offsets ?? [0],
        source: 'manual' as const,
      };

      try {
        const { data, error } = await supabase
          .from('tasks')
          .insert(rowPayload)
          .select('*')
          .single();

        if (error) throw error;
        return data as Task;
      } catch (err) {
        if (isLikelyNetworkError(err)) {
          const tempId = `local-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
          const nowIso = new Date().toISOString();
          await enqueueOfflineMutation({
            id: tempId,
            table: 'tasks',
            op: 'insert',
            payload: rowPayload,
            createdAt: nowIso,
          });
          return {
            ...rowPayload,
            id: tempId,
            source_ref: null,
            completed_at: null,
            deleted_at: null,
            created_at: nowIso,
            updated_at: nowIso,
          };
        }
        throw err;
      }
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Task[]>(TASKS_QUERY_KEY, (prev = []) => [created, ...prev]);
      void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
    },
  });
}

export function useUpdateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...patch }: UpdateTaskInput): Promise<Task> => {
      const { data, error } = await supabase
        .from('tasks')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      return data as Task;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<Task[]>(TASKS_QUERY_KEY, (prev = []) =>
        prev.map((t) => (t.id === updated.id ? updated : t)),
      );
      void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
    },
  });
}

export interface CompleteTaskResult {
  completed: Task;
  spawnedNext: Task | null;
}

export function useCompleteTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (task: Task): Promise<CompleteTaskResult> => {
      const nowIso = new Date().toISOString();
      const { data, error } = await supabase
        .from('tasks')
        .update({ status: 'done', completed_at: nowIso })
        .eq('id', task.id)
        .select('*')
        .single();

      if (error) throw error;
      const completed = data as Task;

      let spawnedNext: Task | null = null;
      if (task.recurrence) {
        const nextDue = computeNextTaskDue(task.recurrence, task.due_at);
        if (nextDue) {
          const { data: nextRow, error: nextErr } = await supabase
            .from('tasks')
            .insert({
              user_id: task.user_id,
              project_id: task.project_id,
              kind: task.kind,
              direction: task.direction,
              counterparty: task.counterparty,
              title: task.title,
              notes: task.notes,
              status: 'todo',
              priority: task.priority,
              due_at: nextDue,
              due_is_date_only: task.due_is_date_only,
              tags: task.tags,
              subtasks: task.subtasks.map((s) => ({ ...s, done: false })),
              recurrence: task.recurrence,
              remind_offsets: task.remind_offsets,
              source: task.source,
            })
            .select('*')
            .single();
          if (!nextErr && nextRow) {
            spawnedNext = nextRow as Task;
          }
        }
      }

      return { completed, spawnedNext };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
    },
  });
}

export function useSoftDeleteTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (taskId: string): Promise<void> => {
      const { error } = await supabase
        .from('tasks')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', taskId);
      if (error) throw error;
    },
    onSuccess: (_void, taskId) => {
      queryClient.setQueryData<Task[]>(TASKS_QUERY_KEY, (prev = []) =>
        prev.filter((t) => t.id !== taskId),
      );
      void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: DELETED_TASKS_QUERY_KEY });
    },
  });
}

export function useRestoreTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (taskId: string): Promise<Task> => {
      const { data, error } = await supabase
        .from('tasks')
        .update({ deleted_at: null })
        .eq('id', taskId)
        .select('*')
        .single();
      if (error) throw error;
      return data as Task;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: DELETED_TASKS_QUERY_KEY });
    },
  });
}

export async function flushOfflineTaskMutations(): Promise<number> {
  const queue = await getOfflineMutations();
  if (queue.length === 0) return 0;

  const remaining = [];
  let flushed = 0;
  for (const item of queue) {
    try {
      if (item.op === 'insert') {
        const { error } = await supabase.from(item.table).insert(item.payload);
        if (error) throw error;
      } else if (item.op === 'update' && item.rowId) {
        const { error } = await supabase
          .from(item.table)
          .update(item.payload)
          .eq('id', item.rowId);
        if (error) throw error;
      }
      flushed += 1;
    } catch {
      remaining.push(item);
    }
  }
  await setOfflineMutations(remaining);
  return flushed;
}
