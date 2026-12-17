import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/api/supabase';
import type { CalendarEvent } from '@/types/db';

export const EVENTS_QUERY_KEY = ['events'] as const;

export interface CreateEventInput {
  title: string;
  description?: string | null;
  location?: string | null;
  project_id?: string | null;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  recurrence?: string | null;
  remind_offsets?: number[];
}

export interface UpdateEventInput extends Partial<CreateEventInput> {
  id: string;
  deleted_at?: string | null;
}

export function useEvents() {
  return useQuery({
    queryKey: EVENTS_QUERY_KEY,
    queryFn: async (): Promise<CalendarEvent[]> => {
      const { data, error } = await supabase
        .from('events')
        .select('*')
        .is('deleted_at', null)
        .order('start_at', { ascending: true });

      if (error) throw error;
      return (data ?? []) as CalendarEvent[];
    },
  });
}

export function useCreateEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateEventInput): Promise<CalendarEvent> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('events')
        .insert({
          user_id: userId,
          project_id: input.project_id ?? null,
          title: input.title,
          description: input.description ?? null,
          location: input.location ?? null,
          start_at: input.start_at,
          end_at: input.end_at,
          all_day: input.all_day ?? false,
          recurrence: input.recurrence ?? null,
          remind_offsets: input.remind_offsets ?? [10],
          source: 'manual',
        })
        .select('*')
        .single();

      if (error) throw error;
      return data as CalendarEvent;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });
}

export function useUpdateEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...patch }: UpdateEventInput): Promise<CalendarEvent> => {
      const { data, error } = await supabase
        .from('events')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      return data as CalendarEvent;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });
}

export function useSoftDeleteEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (eventId: string): Promise<void> => {
      const { error } = await supabase
        .from('events')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', eventId);

      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });
}
