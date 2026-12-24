import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { postJson } from '@/api/backend';
import { supabase } from '@/api/supabase';
import type { Note } from '@/types/db';

export const NOTES_KEY = ['notes'] as const;

/** Summarized and checked on the server. The full text is always kept with the note. */
export const createNote = (text: string) => postJson<Note>('/v1/notes', { text }, 'Could not save this note.');

export function useNotes() {
  return useQuery({
    queryKey: NOTES_KEY,
    queryFn: async (): Promise<Note[]> => {
      const { data, error } = await supabase.from('notes').select('*').is('deleted_at', null)
        .order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(300);
      if (error) throw error;
      return (data ?? []) as Note[];
    },
  });
}

export function useCreateNote() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: createNote,
    onSuccess: () => client.invalidateQueries({ queryKey: NOTES_KEY }),
  });
}

export function useUpdateNote() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Note> & { id: string }) => {
      const { error } = await supabase.from('notes').update(patch).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: NOTES_KEY }),
  });
}
