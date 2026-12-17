import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { supabase } from '@/api/supabase';
import type { ChatMessage, ConversationState } from '@/types/db';

export const CHAT_MESSAGES_KEY = ['chat_messages'] as const;
export const CONVERSATION_STATE_KEY = ['conversation_state'] as const;
const PAGE_SIZE = 30;

export function useChatMessages() {
  return useInfiniteQuery({
    queryKey: CHAT_MESSAGES_KEY,
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }): Promise<ChatMessage[]> => {
      let query = supabase
        .from('messages')
        .select('*')
        .order('seq', { ascending: false })
        .limit(PAGE_SIZE);

      if (pageParam !== null) {
        query = query.lt('seq', pageParam);
      }

      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as ChatMessage[];
    },
    getNextPageParam: (lastPage) => {
      if (lastPage.length < PAGE_SIZE) return undefined;
      return lastPage[lastPage.length - 1]?.seq ?? undefined;
    },
  });
}

export function useConversationState() {
  return useQuery({
    queryKey: CONVERSATION_STATE_KEY,
    queryFn: async (): Promise<ConversationState | null> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) return null;

      const { data, error } = await supabase
        .from('conversation_state')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;
      return (data as ConversationState | null) ?? null;
    },
  });
}

/**
 * Subscribe to Supabase Realtime on public.messages for dropped-stream recovery (P2-10).
 */
export function useChatRealtime() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const channel = supabase
      .channel('pilot-messages-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'messages' },
        () => {
          void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [queryClient]);
}
