import { create } from 'zustand';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  description?: string;
  action?: ToastAction;
}

interface ToastState {
  toasts: ToastItem[];
  push: (message: string, tone?: ToastTone, description?: string, action?: ToastAction) => void;
  dismiss: (id: string) => void;
}

const MAX_TOASTS = 4;

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (message, tone = 'info', description, action) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next = [
      ...get().toasts.slice(-(MAX_TOASTS - 1)),
      { id, tone, message, description, action },
    ];
    set({ toasts: next });
    const duration = action ? 7500 : tone === 'error' ? 5200 : 3200;
    window.setTimeout(() => {
      get().dismiss(id);
    }, duration);
  },
  dismiss: (id) => {
    set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }));
  },
}));

export const toast = {
  info: (message: string, description?: string, action?: ToastAction) =>
    useToastStore.getState().push(message, 'info', description, action),
  success: (message: string, description?: string, action?: ToastAction) =>
    useToastStore.getState().push(message, 'success', description, action),
  warning: (message: string, description?: string, action?: ToastAction) =>
    useToastStore.getState().push(message, 'warning', description, action),
  error: (message: string, description?: string, action?: ToastAction) =>
    useToastStore.getState().push(message, 'error', description, action),
};
