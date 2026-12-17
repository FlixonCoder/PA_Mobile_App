import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/api/supabase';
import { DEFAULT_TIMEZONE } from '@/lib/dates';
import type { Profile, ProfileSettings } from '@/types/db';

export const PROFILE_QUERY_KEY = ['profile'] as const;

export function useProfile() {
  return useQuery({
    queryKey: PROFILE_QUERY_KEY,
    queryFn: async (): Promise<Profile | null> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) return null;

      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;
      return (data as Profile | null) ?? null;
    },
  });
}

export function useTimezone(): string {
  const { data } = useProfile();
  return data?.timezone || DEFAULT_TIMEZONE;
}

export interface UpdateProfileInput {
  display_name?: string | null;
  timezone?: string;
  settings?: ProfileSettings;
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (patch: UpdateProfileInput): Promise<Profile> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('profiles')
        .update(patch)
        .eq('user_id', userId)
        .select('*')
        .single();

      if (error) throw error;
      return data as Profile;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(PROFILE_QUERY_KEY, updated);
    },
  });
}
