import type {
  ApiErrorResponse,
  AuthMeResponse,
  ChangePasswordRequest,
  ChangePasswordResponse,
  ClaimLegacyAssetsRequest,
  ClaimLegacyAssetsResponse,
  ForgotPasswordRequest,
  ForgotPasswordResponse,
  LegacyAssetsStatusResponse,
  LoginRequest,
  LoginResponse,
  OAuthProviderId,
  ProfileDetailResponse,
  ProfileSessionsResponse,
  RegisterRequest,
  RegisterResponse,
  ResetPasswordRequest,
  ResetPasswordResponse,
  SendVerificationCodeRequest,
  SendVerificationCodeResponse,
  UnlinkOAuthResponse,
  UpdateProfileRequest,
  UpdateProfileResponse,
  UploadAvatarResponse,
  UserQuotaSummary,
  VerifyEmailRequest,
  VerifyEmailResponse,
} from '@snapbuild/shared';
import { ApiClientError } from './api';

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as Partial<ApiErrorResponse>;
      if (json.error?.message) {
        return new ApiClientError(json.error.message, res.status, json.error.code ?? 'API_ERROR');
      }
    }
    const text = await res.text();
    return new ApiClientError(text || `请求失败（HTTP ${res.status}）`, res.status);
  } catch {
    return new ApiClientError(`请求失败（HTTP ${res.status}）`, res.status);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export function getAuthMe(): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>('/api/auth/me');
}

export async function getQuota(): Promise<UserQuotaSummary> {
  const raw = await requestJson<UserQuotaSummary | { quota: UserQuotaSummary }>('/api/auth/quota');
  if (raw && typeof raw === 'object' && 'quota' in raw && raw.quota) {
    return raw.quota;
  }
  return raw as UserQuotaSummary;
}

export function register(body: RegisterRequest): Promise<RegisterResponse> {
  return requestJson<RegisterResponse>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function login(body: LoginRequest): Promise<LoginResponse> {
  return requestJson<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function logout(): Promise<void> {
  return requestJson<void>('/api/auth/logout', {
    method: 'POST',
  });
}

export function sendVerificationCode(
  body?: SendVerificationCodeRequest,
): Promise<SendVerificationCodeResponse> {
  return requestJson<SendVerificationCodeResponse>('/api/auth/send-verification-code', {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
}

export function verifyEmail(body: VerifyEmailRequest): Promise<VerifyEmailResponse> {
  return requestJson<VerifyEmailResponse>('/api/auth/verify-email', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function forgotPassword(body: ForgotPasswordRequest): Promise<ForgotPasswordResponse> {
  return requestJson<ForgotPasswordResponse>('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function resetPassword(body: ResetPasswordRequest): Promise<ResetPasswordResponse> {
  return requestJson<ResetPasswordResponse>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function getOAuthStartUrl(
  provider: OAuthProviderId,
  mode: 'login' | 'link',
  redirect = '/',
): string {
  return `/api/auth/oauth/${provider}/start?mode=${mode}&redirect=${encodeURIComponent(redirect)}`;
}

export function getProfile(): Promise<ProfileDetailResponse> {
  return requestJson<ProfileDetailResponse>('/api/profile');
}

export function updateProfile(body: UpdateProfileRequest): Promise<UpdateProfileResponse> {
  return requestJson<UpdateProfileResponse>('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function uploadAvatar(file: File): Promise<UploadAvatarResponse> {
  const formData = new FormData();
  formData.append('avatar', file, file.name);
  // 上传 FormData 时不手动设置 Content-Type，交由浏览器自动注入 multipart boundary
  const res = await fetch('/api/profile/avatar', {
    method: 'POST',
    credentials: 'same-origin',
    body: formData,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as UploadAvatarResponse;
}

export function deleteAvatar(): Promise<UpdateProfileResponse> {
  return requestJson<UpdateProfileResponse>('/api/profile/avatar', {
    method: 'DELETE',
  });
}

export function changePassword(body: ChangePasswordRequest): Promise<ChangePasswordResponse> {
  return requestJson<ChangePasswordResponse>('/api/profile/password', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function listProfileSessions(): Promise<ProfileSessionsResponse> {
  return requestJson<ProfileSessionsResponse>('/api/profile/sessions');
}

export function revokeProfileSession(sessionId: string): Promise<void> {
  return requestJson<void>(`/api/profile/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export function revokeOtherProfileSessions(): Promise<
  { ok?: boolean; revokedCount?: number } | undefined
> {
  return requestJson<{ ok?: boolean; revokedCount?: number } | undefined>(
    '/api/profile/sessions/revoke-others',
    {
      method: 'POST',
    },
  );
}

export function unlinkOAuthAccount(provider: OAuthProviderId): Promise<UnlinkOAuthResponse> {
  return requestJson<UnlinkOAuthResponse>(`/api/profile/oauth/${provider}`, {
    method: 'DELETE',
  });
}

export function getLegacyAssets(): Promise<LegacyAssetsStatusResponse> {
  return requestJson<LegacyAssetsStatusResponse>('/api/profile/legacy-assets');
}

export function claimLegacyAssets(
  body: ClaimLegacyAssetsRequest,
): Promise<ClaimLegacyAssetsResponse> {
  return requestJson<ClaimLegacyAssetsResponse>('/api/profile/claim-legacy-assets', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export const authApi = {
  getAuthMe,
  getQuota,
  register,
  login,
  logout,
  sendVerificationCode,
  verifyEmail,
  forgotPassword,
  resetPassword,
  getOAuthStartUrl,
  getProfile,
  updateProfile,
  uploadAvatar,
  deleteAvatar,
  changePassword,
  listProfileSessions,
  revokeProfileSession,
  revokeOtherProfileSessions,
  unlinkOAuthAccount,
  getLegacyAssets,
  claimLegacyAssets,
};
