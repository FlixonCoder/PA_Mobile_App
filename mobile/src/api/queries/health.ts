import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { postBytes, postJson } from '@/api/backend';
import { supabase } from '@/api/supabase';
import { dayRange } from '@/lib/health';
import type { FoodItem, HealthGoals, HealthLog, Meal } from '@/types/db';

export const HEALTH_KEY = ['health'] as const;

async function userId() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in again.');
  return data.session.user.id;
}

/** Logs for the seven days ending on `day`, so one request feeds both the day and the chart. */
export function useHealthWeek(day: string) {
  return useQuery({
    queryKey: [...HEALTH_KEY, 'week', day],
    queryFn: async (): Promise<HealthLog[]> => {
      const { start, end } = dayRange(day, 7);
      const { data, error } = await supabase.from('health_logs').select('*')
        .gte('logged_at', start).lt('logged_at', end).order('logged_at', { ascending: true });
      if (error) throw error;
      return (data ?? []) as HealthLog[];
    },
  });
}

export function useHealthGoals() {
  return useQuery({
    queryKey: [...HEALTH_KEY, 'goals'],
    queryFn: async (): Promise<HealthGoals | null> => {
      const { data, error } = await supabase.from('health_goals').select('*').maybeSingle();
      if (error) throw error;
      return data as HealthGoals | null;
    },
  });
}

export function useHealthActions() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: HEALTH_KEY });
  const add = useMutation({
    mutationFn: async (rows: Partial<HealthLog>[]) => {
      const user_id = await userId();
      const { error } = await supabase.from('health_logs').insert(rows.map(r => ({ ...r, user_id })));
      if (error) throw error;
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('health_logs').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: refresh,
  });
  const saveGoals = useMutation({
    mutationFn: async (goals: Partial<HealthGoals>) => {
      const { error } = await supabase.from('health_goals')
        .upsert({ ...goals, user_id: await userId() }, { onConflict: 'user_id' });
      if (error) throw error;
    },
    onSuccess: refresh,
  });
  return { add, remove, saveGoals };
}

export const readMeal = (text: string) =>
  postJson<{ items: FoodItem[] }>('/v1/health/meal', { text }, 'Could not read that meal.').then(r => r.items);

export const readMealPhoto = (photo: ArrayBuffer) =>
  postBytes<{ items: FoodItem[] }>('/v1/health/photo', photo, 'image/jpeg', 'Could not read that photo.').then(r => r.items);

export type BodyStats = Pick<HealthGoals, 'sex' | 'age' | 'height_cm' | 'weight_kg' | 'activity' | 'goal'>;
export type Targets = Pick<HealthGoals,
  'kcal' | 'protein_g' | 'carbs_g' | 'fat_g' | 'fibre_g' | 'water_ml' | 'exercise_min' | 'sleep_min'>;

export const suggestTargets = (stats: BodyStats) =>
  postJson<Targets>('/v1/health/targets', stats, 'Could not work out your targets.');

export const foodRows = (items: FoodItem[], meal: Meal, loggedAt: string): Partial<HealthLog>[] =>
  items.map(i => ({ ...i, kind: 'food', meal, logged_at: loggedAt }));
