import { create } from 'zustand';
import type { AuthMeResponse, AuthUser, PublicAuthConfig } from '@snapbuild/shared';
import { ApiClientError } from '../lib/api';
import { authApi } from '../lib/authApi';
import { toast } from './useToastStore';
import { useWorkspaceStore } from './useWorkspaceStore';

export type AuthModalTab = 'login' | 'register' | 'forgot';
export type ProfileSection = 'profile' | 'security' | 'oauth' | 'assets';

const DEFAULT_AUTH_CONFIG: PublicAuthConfig = {
  requireLogin: true,
  allowUserRegistration: true,
  requireEmailVerification: true,
  githubOAuthEnabled: false,
  googleOAuthEnabled: false,
  mailMode: 'local_preview',
};

interface AuthState {
  initialized: boolean;
  loading: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  currentSessionId: string | null;
  authConfig: PublicAuthConfig;
  bannedNotice: string | null;
  authModalOpen: boolean;
  authModalTab: AuthModalTab;
  profileOpen: boolean;
  profileSection: ProfileSection;

  fetchMe: () => Promise<AuthMeResponse | null>;
  setUser: (user: AuthUser | null) => void;
  setBannedNotice: (notice: string | null) => void;
  logout: () => Promise<void>;
  handleAuthError: (err: unknown) => boolean;
  openAuthModal: (tab?: AuthModalTab) => void;
  closeAuthModal: () => void;
  openProfile: (section?: ProfileSection) => void;
  closeProfile: () => void;
}

// 递增请求序号，防止并发刷新时过期响应覆写最新鉴权态
let meFetchSeq = 0;
// 节流时间戳，防止并发请求同时返回 401/403 时重复弹窗与重置
let lastAuthErrorAt = 0;

export const useAuthStore = create<AuthState>((set, get) => ({
  initialized: false,
  loading: false,
  authenticated: false,
  user: null,
  currentSessionId: null,
  authConfig: DEFAULT_AUTH_CONFIG,
  bannedNotice: null,
  authModalOpen: false,
  authModalTab: 'login',
  profileOpen: false,
  profileSection: 'profile',

  fetchMe: async () => {
    const seq = ++meFetchSeq;
    set({ loading: true });
    try {
      const res = await authApi.getAuthMe();
      if (seq !== meFetchSeq) return null;
      set((state) => ({
        initialized: true,
        loading: false,
        authenticated: Boolean(res.authenticated && res.user),
        user: res.authenticated ? res.user : null,
        currentSessionId: res.authenticated ? res.currentSessionId : null,
        authConfig: res.authConfig ?? DEFAULT_AUTH_CONFIG,
        bannedNotice: res.bannedNotice ?? (res.authenticated ? null : state.bannedNotice),
        authModalOpen: res.authenticated ? false : state.authModalOpen,
      }));
      return res;
    } catch {
      if (seq !== meFetchSeq) return null;
      set({
        initialized: true,
        loading: false,
      });
      return null;
    }
  },

  setUser: (user) => {
    set((state) => ({
      initialized: true,
      authenticated: Boolean(user),
      user,
      bannedNotice: user ? null : state.bannedNotice,
      authModalOpen: user ? false : state.authModalOpen,
    }));
  },

  setBannedNotice: (notice) => set({ bannedNotice: notice }),

  logout: async () => {
    try {
      await authApi.logout();
    } catch {
      // 即便服务端会话已失效也继续完成本地清理
    } finally {
      meFetchSeq += 1;
      useWorkspaceStore.getState().resetWorkspaceForAuthChange();
      set({
        authenticated: false,
        user: null,
        currentSessionId: null,
        profileOpen: false,
        authModalOpen: false,
      });
      toast.info('已退出登录');
    }
  },

  handleAuthError: (err) => {
    if (!(err instanceof ApiClientError)) return false;

    const isAuthRequired = err.status === 401 && err.code === 'AUTH_REQUIRED';
    const isUserBanned = err.status === 403 && err.code === 'USER_BANNED';
    if (!isAuthRequired && !isUserBanned) return false;

    const now = Date.now();
    const shouldNotify = now - lastAuthErrorAt > 1500;
    lastAuthErrorAt = now;

    // 立即清理本地登录态与工作台敏感态，避免残留上一账号数据
    useWorkspaceStore.getState().resetWorkspaceForAuthChange();

    if (isUserBanned) {
      const reason = err.message || '当前账号已被管理员停用，无法继续使用';
      set({
        authenticated: false,
        user: null,
        currentSessionId: null,
        profileOpen: false,
        bannedNotice: reason,
        authModalOpen: !get().authConfig.requireLogin,
        authModalTab: 'login',
      });
      if (shouldNotify) {
        toast.error('账号已被停用', reason);
      }
      void get().fetchMe();
      return true;
    }

    // 401 AUTH_REQUIRED
    set({
      authenticated: false,
      user: null,
      currentSessionId: null,
      profileOpen: false,
    });
    if (shouldNotify) {
      toast.warning('登录状态已失效', '请重新登录后继续操作');
    }
    void get()
      .fetchMe()
      .then((res) => {
        const requireLogin = res?.authConfig?.requireLogin ?? get().authConfig.requireLogin;
        const isAuthed = res?.authenticated ?? get().authenticated;
        if (!isAuthed && !requireLogin) {
          set({ authModalOpen: true, authModalTab: 'login' });
        }
      });
    return true;
  },

  openAuthModal: (tab = 'login') =>
    set({
      authModalOpen: true,
      authModalTab: tab,
    }),

  closeAuthModal: () => set({ authModalOpen: false }),

  openProfile: (section = 'profile') =>
    set({
      profileOpen: true,
      profileSection: section,
    }),

  closeProfile: () => set({ profileOpen: false }),
}));
