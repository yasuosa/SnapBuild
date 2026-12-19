import { create } from 'zustand';
import type {
  AgentMode,
  AuthMeResponse,
  AuthUser,
  BackendStack,
  FrontendStack,
  PublicAuthConfig,
  UserQuotaSummary,
} from '@snapbuild/shared';
import { ApiClientError } from '../lib/api';
import { authApi } from '../lib/authApi';
import { toast } from './useToastStore';
import { useWorkspaceStore } from './useWorkspaceStore';

export type AuthModalTab = 'login' | 'register' | 'forgot';
export type ProfileSection = 'profile' | 'security' | 'oauth' | 'assets';

export type PendingAuthAction =
  | {
      type: 'generate';
      prompt: string;
      frontendStack: FrontendStack;
      backendStack: BackendStack;
      mode?: AgentMode;
      skillSlugs?: string[];
      title?: string;
      sessionId?: string;
      baseVersionId?: string | null;
    }
  | {
      type: 'fork';
      slug: string;
    };

interface StoredPendingActionEnvelope {
  action: PendingAuthAction;
  savedAt: number;
  expiresAt: number;
}

const PENDING_ACTION_STORAGE_KEY = 'snapbuild_pending_action_v1';
const PENDING_ACTION_TTL_MS = 10 * 60 * 1000;

function isValidPendingAction(raw: unknown): raw is PendingAuthAction {
  if (!raw || typeof raw !== 'object') return false;
  const record = raw as Record<string, unknown>;
  if (record.type === 'fork') {
    return typeof record.slug === 'string' && record.slug.trim().length > 0;
  }
  if (record.type === 'generate') {
    const validSessionId =
      record.sessionId === undefined ||
      (typeof record.sessionId === 'string' && record.sessionId.trim().length > 0);
    const validBaseVersionId =
      record.baseVersionId === undefined ||
      record.baseVersionId === null ||
      typeof record.baseVersionId === 'string';
    return (
      typeof record.prompt === 'string' &&
      typeof record.frontendStack === 'string' &&
      typeof record.backendStack === 'string' &&
      validSessionId &&
      validBaseVersionId
    );
  }
  return false;
}

export function savePendingAction(action: PendingAuthAction): void {
  if (typeof window === 'undefined') return;
  try {
    const now = Date.now();
    const payload: StoredPendingActionEnvelope = {
      action,
      savedAt: now,
      expiresAt: now + PENDING_ACTION_TTL_MS,
    };
    window.sessionStorage.setItem(PENDING_ACTION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors in restricted browsing modes
  }
}

export function clearPendingAction(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_ACTION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function peekPendingAction(): PendingAuthAction | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_ACTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPendingActionEnvelope>;
    if (
      !parsed ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= Date.now() ||
      !isValidPendingAction(parsed.action)
    ) {
      window.sessionStorage.removeItem(PENDING_ACTION_STORAGE_KEY);
      return null;
    }
    return parsed.action;
  } catch {
    clearPendingAction();
    return null;
  }
}

export function consumePendingAction(): PendingAuthAction | null {
  const action = peekPendingAction();
  clearPendingAction();
  return action;
}

export function isGuestTrialExceededError(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) return false;
  if (err.code === 'GUEST_TRIAL_EXCEEDED' || err.code === 'GUEST_QUOTA_EXCEEDED') {
    return err.status === 401 || err.status === 429;
  }
  return false;
}

export function isAuthBlockingError(err: unknown): err is ApiClientError {
  if (!(err instanceof ApiClientError)) return false;
  if (err.status === 401 && err.code === 'AUTH_REQUIRED') return true;
  if (isGuestTrialExceededError(err)) return true;
  if (err.status === 403 && err.code === 'USER_BANNED') return true;
  return false;
}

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
  isAdminSession: boolean;
  quota: UserQuotaSummary | null;
  guestTrialRemaining: number | null;
  bannedNotice: string | null;
  authModalOpen: boolean;
  authModalTab: AuthModalTab;
  authModalHint: string | null;
  profileOpen: boolean;
  profileSection: ProfileSection;

  fetchMe: () => Promise<AuthMeResponse | null>;
  refreshQuota: () => Promise<UserQuotaSummary | null>;
  setUser: (user: AuthUser | null) => void;
  setBannedNotice: (notice: string | null) => void;
  logout: () => Promise<void>;
  handleAuthError: (err: unknown) => boolean;
  openAuthModal: (tab?: AuthModalTab, hint?: string | null) => void;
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
  isAdminSession: false,
  quota: null,
  guestTrialRemaining: null,
  bannedNotice: null,
  authModalOpen: false,
  authModalTab: 'login',
  authModalHint: null,
  profileOpen: false,
  profileSection: 'profile',

  fetchMe: async () => {
    const seq = ++meFetchSeq;
    set({ loading: true });
    try {
      const res = await authApi.getAuthMe();
      if (seq !== meFetchSeq) return null;
      const isAuthed = Boolean(res.authenticated && res.user);
      set((state) => ({
        initialized: true,
        loading: false,
        authenticated: isAuthed,
        user: isAuthed ? res.user : null,
        currentSessionId: isAuthed ? res.currentSessionId : null,
        authConfig: res.authConfig ?? DEFAULT_AUTH_CONFIG,
        isAdminSession: Boolean(res.isAdminSession),
        quota: isAuthed ? (res.quota ?? null) : null,
        guestTrialRemaining:
          typeof res.guestTrialRemaining === 'number' ? res.guestTrialRemaining : null,
        bannedNotice: res.bannedNotice ?? (isAuthed ? null : state.bannedNotice),
        authModalOpen: isAuthed ? false : state.authModalOpen,
        authModalHint: isAuthed ? null : state.authModalHint,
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

  refreshQuota: async () => {
    if (!get().authenticated) {
      set({ quota: null });
      return null;
    }
    try {
      const quota = await authApi.getQuota();
      if (get().authenticated) {
        set({ quota });
      }
      return quota;
    } catch {
      return null;
    }
  },

  setUser: (user) => {
    set((state) => ({
      initialized: true,
      authenticated: Boolean(user),
      user,
      quota: user ? state.quota : null,
      bannedNotice: user ? null : state.bannedNotice,
      authModalOpen: user ? false : state.authModalOpen,
      authModalHint: user ? null : state.authModalHint,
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
      clearPendingAction();
      useWorkspaceStore.getState().resetWorkspaceForAuthChange();
      set({
        authenticated: false,
        user: null,
        currentSessionId: null,
        quota: null,
        profileOpen: false,
        authModalOpen: false,
        authModalHint: null,
      });
      toast.info('已退出登录');
      // 重新同步站点配置、游客剩余试玩次数与独立管理员会话态
      void get().fetchMe();
    }
  },

  handleAuthError: (err) => {
    if (!isAuthBlockingError(err)) return false;

    const isGuestTrialExceeded = isGuestTrialExceededError(err);
    const isUserBanned = err.status === 403 && err.code === 'USER_BANNED';

    const now = Date.now();
    const shouldNotify = now - lastAuthErrorAt > 1500;
    lastAuthErrorAt = now;

    const wasAuthenticated = get().authenticated;
    if (wasAuthenticated) {
      // 立即清理本地登录态与工作台敏感态，避免残留上一账号数据
      useWorkspaceStore.getState().resetWorkspaceForAuthChange();
    } else if (useWorkspaceStore.getState().isGenerating) {
      // 游客态 401/403 兜底收敛本地生成态，杜绝任何入口遗漏导致工作台永久卡死在 isGenerating: true
      useWorkspaceStore.getState().abortLocalGenerationForAuth();
    }

    if (isUserBanned) {
      const reason = err.message || '当前账号已被管理员停用，无法继续使用';
      set({
        authenticated: false,
        user: null,
        currentSessionId: null,
        quota: null,
        profileOpen: false,
        bannedNotice: reason,
        authModalOpen: true,
        authModalTab: 'login',
        authModalHint: null,
      });
      if (shouldNotify) {
        toast.error('账号已被停用', reason);
      }
      void get().fetchMe();
      return true;
    }

    // 游客试跑耗尽（显式 GUEST_TRIAL_EXCEEDED 或未登录态携带体验次数耗尽语义的 401）
    const isGuestTrialHint =
      isGuestTrialExceeded ||
      (!wasAuthenticated && /体验次数|试玩次数/.test(err.message ?? ''));
    if (isGuestTrialHint) {
      const hint = '免费体验次数已用完，登录后即可继续创作';
      set({
        authenticated: false,
        user: null,
        currentSessionId: null,
        quota: null,
        guestTrialRemaining: 0,
        profileOpen: false,
        authModalOpen: true,
        authModalTab: 'login',
        authModalHint: hint,
      });
      if (shouldNotify) {
        toast.warning(
          '免费体验次数已用完',
          '登录后即可继续创作，解锁每日免费生成额度与云端历史记录',
        );
      }
      void get().fetchMe();
      return true;
    }

    // 401 AUTH_REQUIRED：开放门户下统一弹出登录弹窗，不再跳转全屏阻断墙
    set({
      authenticated: false,
      user: null,
      currentSessionId: null,
      quota: null,
      profileOpen: false,
      authModalOpen: true,
      authModalTab: 'login',
      authModalHint: wasAuthenticated ? '登录状态已失效，请重新登录' : '请先登录后继续操作',
    });
    if (shouldNotify) {
      toast.warning(
        wasAuthenticated ? '登录状态已失效' : '请先登录账号',
        wasAuthenticated ? '请重新登录后继续操作' : '登录后即可继续体验完整构建能力',
      );
    }
    void get().fetchMe();
    return true;
  },

  openAuthModal: (tab = 'login', hint = null) =>
    set({
      authModalOpen: true,
      authModalTab: tab,
      authModalHint: hint ?? null,
    }),

  closeAuthModal: () => {
    // 仅在用户尚未登录（主动取消登录弹窗）时清理待执行的延迟动作，避免影响登录成功后的自动消费
    if (!get().authenticated) {
      clearPendingAction();
    }
    set({ authModalOpen: false, authModalHint: null });
  },

  openProfile: (section = 'profile') =>
    set({
      profileOpen: true,
      profileSection: section,
    }),

  closeProfile: () => set({ profileOpen: false }),
}));
