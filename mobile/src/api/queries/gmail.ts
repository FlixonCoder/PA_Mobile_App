import { useQuery } from '@tanstack/react-query';

import { isBackendConfigured } from '@/api/backend';
import { fetchGmailStatus } from '@/api/gmail';
import { isSupabaseConfigured, supabase } from '@/api/supabase';
import type { EmailDigest, GmailStatus, PendingActionRow } from '@/types/db';

export const GMAIL_STATUS_KEY = ['gmail', 'status'] as const;
export const EMAIL_DIGESTS_KEY = ['gmail', 'digests'] as const;
export const EMAIL_PROPOSALS_KEY = ['gmail', 'proposals'] as const;

export function useGmailStatus() {
  return useQuery<GmailStatus>({
    queryKey: GMAIL_STATUS_KEY,
    enabled: isBackendConfigured && isSupabaseConfigured,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        return { connected: false, status: 'not_connected' };
      }
      return fetchGmailStatus(token);
    },
  });
}

export function useEmailDigests() {
  return useQuery<EmailDigest[]>({
    queryKey: EMAIL_DIGESTS_KEY,
    enabled: isSupabaseConfigured,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('email_digests')
        .select('*')
        .order('received_at', { ascending: false })
        .limit(40);
      if (error) throw error;
      return (data ?? []) as EmailDigest[];
    },
  });
}

export function useEmailProposals() {
  return useQuery<PendingActionRow[]>({
    queryKey: EMAIL_PROPOSALS_KEY,
    enabled: isSupabaseConfigured,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('pending_actions')
        .select('*')
        .eq('source', 'email')
        .eq('status', 'proposed')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as PendingActionRow[];
    },
  });
}
