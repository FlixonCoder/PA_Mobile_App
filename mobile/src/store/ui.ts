import { create } from 'zustand';

export type BackendStatus = 'warming' | 'online' | 'offline';

interface UIState {
  backendStatus: BackendStatus;
  setBackendStatus: (status: BackendStatus) => void;
}

export const useUIStore = create<UIState>((set) => ({
  backendStatus: 'warming',
  setBackendStatus: (backendStatus) => set({ backendStatus }),
}));
