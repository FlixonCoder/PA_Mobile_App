import { create } from 'zustand';

import { toLocalDateKey } from '@/lib/dates';

export type BackendStatus = 'warming' | 'online' | 'degraded' | 'offline';

export interface ToastPayload {
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
}

interface UIState {
  backendStatus: BackendStatus;
  setBackendStatus: (status: BackendStatus) => void;
  selectedCalendarDate: string;
  setSelectedCalendarDate: (dateKey: string) => void;
  toast: ToastPayload | null;
  showToast: (toast: ToastPayload) => void;
  clearToast: () => void;
  isLocked: boolean;
  setLocked: (locked: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  backendStatus: 'warming',
  setBackendStatus: (backendStatus) => set({ backendStatus }),
  selectedCalendarDate: toLocalDateKey(new Date()),
  setSelectedCalendarDate: (selectedCalendarDate) => set({ selectedCalendarDate }),
  toast: null,
  showToast: (toast) => set({ toast }),
  clearToast: () => set({ toast: null }),
  isLocked: false,
  setLocked: (isLocked) => set({ isLocked }),
}));
