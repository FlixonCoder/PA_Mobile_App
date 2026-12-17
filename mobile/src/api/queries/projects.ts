import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/api/supabase';
import type {
  BlockContent,
  BlockType,
  Priority,
  Project,
  ProjectBlock,
  ProjectLink,
  ProjectStatus,
} from '@/types/db';

export const PROJECTS_QUERY_KEY = ['projects'] as const;
export const projectQueryKey = (id: string) => ['projects', id] as const;
export const projectBlocksQueryKey = (projectId: string) => ['project_blocks', projectId] as const;

export interface CreateProjectInput {
  title: string;
  icon?: string | null;
  status?: ProjectStatus;
  priority?: Priority;
}

export interface UpdateProjectInput {
  id: string;
  title?: string;
  icon?: string | null;
  status?: ProjectStatus;
  priority?: Priority;
  start_date?: string | null;
  due_date?: string | null;
  tags?: string[];
  links?: ProjectLink[];
  archived?: boolean;
}

export interface UpsertBlockInput {
  id: string;
  project_id: string;
  position: string;
  type: BlockType;
  content: BlockContent;
  parent_id?: string | null;
}

export function useProjects() {
  return useQuery({
    queryKey: PROJECTS_QUERY_KEY,
    queryFn: async (): Promise<Project[]> => {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .order('archived', { ascending: true })
        .order('updated_at', { ascending: false });

      if (error) throw error;
      return (data ?? []) as Project[];
    },
  });
}

export function useProject(projectId: string) {
  return useQuery({
    queryKey: projectQueryKey(projectId),
    enabled: Boolean(projectId),
    queryFn: async (): Promise<Project | null> => {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .eq('id', projectId)
        .maybeSingle();

      if (error) throw error;
      return (data as Project | null) ?? null;
    },
  });
}

export function useCreateProject() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateProjectInput): Promise<Project> => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('projects')
        .insert({
          user_id: userId,
          title: input.title.trim() || 'Untitled',
          icon: input.icon ?? '📌',
          status: input.status ?? 'not_started',
          priority: input.priority ?? 3,
        })
        .select('*')
        .single();

      if (error) throw error;
      return data as Project;
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Project[]>(PROJECTS_QUERY_KEY, (prev = []) => [created, ...prev]);
      queryClient.setQueryData(projectQueryKey(created.id), created);
      void queryClient.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
    },
  });
}

export function useUpdateProject() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...patch }: UpdateProjectInput): Promise<Project> => {
      const { data, error } = await supabase
        .from('projects')
        .update({
          ...patch,
          last_activity_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;
      return data as Project;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(projectQueryKey(updated.id), updated);
      queryClient.setQueryData<Project[]>(PROJECTS_QUERY_KEY, (prev = []) =>
        prev.map((p) => (p.id === updated.id ? updated : p)),
      );
    },
  });
}

export function useProjectBlocks(projectId: string) {
  return useQuery({
    queryKey: projectBlocksQueryKey(projectId),
    enabled: Boolean(projectId),
    queryFn: async (): Promise<ProjectBlock[]> => {
      const { data, error } = await supabase
        .from('project_blocks')
        .select('*')
        .eq('project_id', projectId)
        .order('position', { ascending: true });

      if (error) throw error;
      return (data ?? []) as ProjectBlock[];
    },
  });
}

export function useBatchUpsertBlocks(projectId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (blocks: UpsertBlockInput[]): Promise<ProjectBlock[]> => {
      if (blocks.length === 0) return [];
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) throw new Error('Not authenticated');

      const rows = blocks.map((b) => ({
        id: b.id,
        project_id: b.project_id,
        user_id: userId,
        parent_id: b.parent_id ?? null,
        position: b.position,
        type: b.type,
        content: b.content,
      }));

      const { data, error } = await supabase
        .from('project_blocks')
        .upsert(rows, { onConflict: 'id' })
        .select('*');

      if (error) throw error;
      return (data ?? []) as ProjectBlock[];
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectBlocksQueryKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
    },
  });
}

export function useDeleteBlock(projectId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (blockId: string): Promise<void> => {
      const { error } = await supabase.from('project_blocks').delete().eq('id', blockId);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectBlocksQueryKey(projectId) });
    },
  });
}
