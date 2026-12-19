export type UserRole = 'user' | 'admin';
export type UserStatus = 'active' | 'banned';
export type OAuthProviderId = 'github' | 'google';
export type EmailCodePurpose = 'verify_email' | 'reset_password';
export type MailDeliveryMode = 'smtp' | 'local_preview';

export interface AuthUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  username: string | null;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  hasPassword: boolean;
  role: UserRole;
  status: UserStatus;
  lastLoginAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface OAuthAccountItem {
  id: string;
  provider: OAuthProviderId;
  providerEmail: string | null;
  providerUsername: string | null;
  providerAvatarUrl: string | null;
  createdAt: number;
}

export interface UserSessionDeviceItem {
  id: string;
  isCurrent: boolean;
  ipPreview: string;
  userAgent: string;
  deviceLabel: string;
  lastActiveAt: number;
  expiresAt: number;
  createdAt: number;
}

export interface ClaimedAssetsSummary {
  sessions: number;
  shares: number;
  attachments: number;
}

export interface LegacyAssetsStatusResponse {
  sessionsCount: number;
  sharesCount: number;
  attachmentsCount: number;
  canClaim: boolean;
  reason?: string;
}

export interface UserProfileStats {
  sessionsCount: number;
  versionsCount: number;
  runsCount: number;
  activeSharesCount: number;
  totalShareViews: number;
  totalShareForks: number;
}

export interface UserQuotaSummary {
  ymd: string;
  dailyRunLimit: number;
  usedRuns: number;
  byokRuns: number;
  remainingRuns: number | null;
  dailyTokenLimit: number;
  usedTokens: number;
  cachedTokens: number;
  remainingTokens: number | null;
  isByokActive: boolean;
  allowUserByok: boolean;
  unlimited: boolean;
}

export interface PublicAuthConfig {
  githubOAuthEnabled: boolean;
  googleOAuthEnabled: boolean;
  mailMode: MailDeliveryMode;
  requireLogin: boolean;
  allowUserRegistration: boolean;
  requireEmailVerification: boolean;
  allowUserByok?: boolean;
  allowGuestTrialRuns?: number;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  currentSessionId: string | null;
  authConfig: PublicAuthConfig;
  bannedNotice?: string;
  isAdminSession?: boolean;
  quota?: UserQuotaSummary | null;
  guestTrialRemaining?: number | null;
}

export interface RegisterRequest {
  email: string;
  password: string;
  displayName?: string;
  username?: string;
}

export interface RegisterResponse {
  requiresEmailVerification: boolean;
  email: string;
  user: AuthUser | null;
  mailMode?: MailDeliveryMode;
  cooldownSeconds?: number;
  devPreviewCode?: string;
  claimedAssets?: ClaimedAssetsSummary;
}

export interface LoginRequest {
  account: string;
  password: string;
}

export interface LoginResponse {
  user: AuthUser;
  claimedAssets: ClaimedAssetsSummary;
}

export interface SendVerificationCodeRequest {
  email?: string;
}

export interface SendVerificationCodeResponse {
  ok: true;
  email: string;
  mailMode: MailDeliveryMode;
  cooldownSeconds: number;
  devPreviewCode?: string;
  message: string;
}

export interface VerifyEmailRequest {
  email?: string;
  code: string;
}

export interface VerifyEmailResponse {
  ok: true;
  user: AuthUser;
  claimedAssets?: ClaimedAssetsSummary;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ForgotPasswordResponse {
  ok: true;
  mailMode: MailDeliveryMode;
  cooldownSeconds: number;
  devPreviewCode?: string;
  message: string;
}

export interface ResetPasswordRequest {
  email: string;
  code: string;
  newPassword: string;
}

export interface ResetPasswordResponse {
  ok: true;
  revokedSessions: number;
}

export interface ProfileDetailResponse {
  user: AuthUser;
  oauthAccounts: OAuthAccountItem[];
  stats: UserProfileStats;
  legacyAssets: LegacyAssetsStatusResponse;
}

export interface UpdateProfileRequest {
  displayName?: string;
  username?: string | null;
  bio?: string;
}

export interface UpdateProfileResponse {
  user: AuthUser;
}

export interface UploadAvatarResponse {
  user: AuthUser;
  avatarUrl: string;
}

export interface ChangePasswordRequest {
  currentPassword?: string;
  newPassword: string;
}

export interface ChangePasswordResponse {
  ok: true;
  revokedOtherSessions: number;
  user: AuthUser;
}

export interface ProfileSessionsResponse {
  sessions: UserSessionDeviceItem[];
}

export interface UnlinkOAuthResponse {
  ok: true;
  oauthAccounts: OAuthAccountItem[];
}

export interface ClaimLegacyAssetsRequest {
  claimSessions?: boolean;
  claimShares?: boolean;
  claimAttachments?: boolean;
}

export interface ClaimLegacyAssetsResponse {
  ok: true;
  claimed: ClaimedAssetsSummary;
  legacyAssets: LegacyAssetsStatusResponse;
}
