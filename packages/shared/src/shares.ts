import type { Session, Version } from './models.js';
import type { BackendStack, FrontendStack } from './stacks.js';

export type ShareStatus = 'active' | 'disabled' | 'reported' | 'deleted';
export type ExploreReviewStatus = 'none' | 'pending' | 'approved' | 'rejected';
export type ExploreCategory =
  | 'landing'
  | 'dashboard'
  | 'saas'
  | 'tool'
  | 'ai'
  | 'ecommerce'
  | 'other';

export interface SharedArtifact {
  id: string;
  slug: string;
  shareUrl: string;
  sourceSessionId: string | null;
  sourceVersionId: string | null;
  versionNumber: number;
  title: string;
  description: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  status: ShareStatus;
  disableReason?: string | null;
  allowCodeView: boolean;
  allowFork: boolean;
  hasPassword: boolean;
  viewCount: number;
  forkCount: number;
  reportCount: number;
  likeCount?: number;
  exploreStatus?: ExploreReviewStatus;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
  exploreRejectReason?: string | null;
  staticPreviewUrl?: string | null;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicShareFile {
  path: string;
  content: string;
  language: string;
}

export interface PublicShareMeta {
  slug: string;
  title: string;
  description: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  versionNumber: number;
  allowCodeView: boolean;
  allowFork: boolean;
  hasPassword: boolean;
  viewCount: number;
  forkCount: number;
  likeCount?: number;
  likedByMe?: boolean;
  exploreStatus?: ExploreReviewStatus;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
  staticPreviewUrl?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicShareDetail {
  locked: boolean;
  share: PublicShareMeta;
  files?: PublicShareFile[];
}

export interface CreateShareRequest {
  title?: string;
  description?: string;
  allowCodeView?: boolean;
  allowFork?: boolean;
  password?: string;
  expiresInDays?: number | null;
  submitToExplore?: boolean;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
}

export interface UpdateShareRequest {
  syncVersionId?: string;
  title?: string;
  description?: string;
  allowCodeView?: boolean;
  allowFork?: boolean;
  password?: string;
  clearPassword?: boolean;
  expiresInDays?: number | null;
  status?: 'active' | 'disabled';
  submitToExplore?: boolean;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
}

export interface ForkShareResponse {
  session: Session;
  version: Version;
}

export interface PublicShowcaseItem {
  slug: string;
  title: string;
  description: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  featured: boolean;
  viewCount: number;
  forkCount: number;
  likeCount?: number;
  likedByMe?: boolean;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
  allowFork: boolean;
  allowCodeView: boolean;
  staticPreviewUrl?: string | null;
  authorName: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicShowcaseResponse {
  items: PublicShowcaseItem[];
  total: number;
}

export interface PublicExploreResponse {
  items: PublicShowcaseItem[];
  total: number;
  page: number;
  pageSize: number;
  categories: Array<{ id: ExploreCategory; label: string; count: number }>;
}

export interface ToggleShareLikeResponse {
  ok: true;
  slug: string;
  liked: boolean;
  likeCount: number;
}
