import { create } from 'zustand';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  description?: string;
}

interface ToastState {
  toasts: ToastItem[];
  push: (message: string, tone?: ToastTone, description?: string) => void;
  dismiss: (id: string) => void;
}

const MAX_TOASTS = 4;

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (message, tone = 'info', description) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next = [...get().toasts.slice(-(MAX_TOASTS - 1)), { id, tone, message, description }];
    set({ toasts: next });
    window.setTimeout(() => {
      get().dismiss(id);
    }, tone === 'error' ? 5200 : 3200);
  },
  dismiss: (id) => {
    set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }));
  },
}));

export const toast = {
  info: (message: string, description?: string) =>
    useToastStore.getState().push(message, 'info', description),
  success: (message: string, description?: string) =>
    useToastStore.getState().push(message, 'success', description),
  warning: (message: string, description?: string) =>
    useToastStore.getState().push(message, 'warning', description),
  error: (message: string, description?: string) =>
    useToastStore.getState().push(message, 'error', description),
};
