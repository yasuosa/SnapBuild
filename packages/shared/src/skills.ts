import type { BackendStack, FrontendStack } from './stacks.js';

export type SkillSource = 'builtin' | 'custom';
export type SkillFileKind = 'script' | 'reference' | 'asset';

export interface SkillFileEntry {
  path: string;
  kind: SkillFileKind;
  sizeBytes: number;
}

export interface SkillItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  triggerHint: string;
  contentMd: string;
  stacks: Array<FrontendStack | BackendStack>;
  tags: string[];
  source: SkillSource;
  enabled: boolean;
  files?: SkillFileEntry[];
  hasScripts?: boolean;
  pluginId?: string | null;
  ownerId?: string | null;
  scope?: 'global' | 'personal';
  canEdit?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CreateSkillRequest {
  slug: string;
  name: string;
  description: string;
  triggerHint?: string;
  contentMd: string;
  stacks?: Array<FrontendStack | BackendStack>;
  tags?: string[];
  enabled?: boolean;
  scope?: 'global' | 'personal';
}

export interface UpdateSkillRequest {
  name?: string;
  description?: string;
  triggerHint?: string;
  contentMd?: string;
  stacks?: Array<FrontendStack | BackendStack>;
  tags?: string[];
  enabled?: boolean;
}

export interface SkillFileDetailResponse {
  path: string;
  kind: SkillFileKind;
  content: string;
  sizeBytes: number;
}

export interface UpsertSkillFileRequest {
  path: string;
  content: string;
}

export interface ImportSkillZipResponse {
  skill: SkillItem;
  importedFiles: number;
}
