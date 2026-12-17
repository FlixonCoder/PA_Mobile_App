import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { isSupabaseConfigured, supabase } from '@/api/supabase';
import type { NewsItem, NewsSource, NewsSourceAdapter } from '@/types/db';

export const NEWS_ITEMS_KEY = ['news', 'items'] as const;
export const NEWS_SOURCES_KEY = ['news', 'sources'] as const;

export function useNewsItems() {
  return useQuery<NewsItem[]>({
    queryKey: NEWS_ITEMS_KEY,
    enabled: isSupabaseConfigured,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('news_items')
        .select('*')
        .order('score', { ascending: false })
        .order('fetched_at', { ascending: false })
        .limit(40);
      if (error) throw error;
      return (data ?? []) as NewsItem[];
    },
  });
}

export function useNewsSources() {
  return useQuery<NewsSource[]>({
    queryKey: NEWS_SOURCES_KEY,
    enabled: isSupabaseConfigured,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('news_sources')
        .select('*')
        .order('created_at', { ascending: true });
      if (error) throw error;
      return (data ?? []) as NewsSource[];
    },
  });
}

export function useCreateNewsSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      name: string;
      url: string;
      topics: string[];
      linkSelector?: string;
    }) => {
      const { data: userData } = await supabase.auth.getUser();
      const uid = userData.user?.id;
      if (!uid) throw new Error('Not signed in');
      const adapter: NewsSourceAdapter = input.linkSelector?.trim()
        ? { strategy: 'selector', link_selector: input.linkSelector.trim() }
        : { strategy: 'auto' };
      const { data, error } = await supabase
        .from('news_sources')
        .insert({
          user_id: uid,
          name: input.name.trim(),
          url: input.url.trim(),
          topics: input.topics,
          adapter,
          enabled: true,
        })
        .select('*')
        .single();
      if (error) throw error;
      return data as NewsSource;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: NEWS_SOURCES_KEY });
    },
  });
}

export function useToggleNewsSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const patch: Record<string, unknown> = { enabled };
      if (enabled) {
        patch.failure_count = 0;
        patch.last_error = null;
      }
      const { error } = await supabase.from('news_sources').update(patch).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: NEWS_SOURCES_KEY });
    },
  });
}

export function useDeleteNewsSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('news_sources').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: NEWS_SOURCES_KEY });
    },
  });
}
