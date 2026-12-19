import type { MessageAttachment } from './attachments.js';
import type { BackendStack, FrontendStack } from './stacks.js';

export type VersionSource = 'ai' | 'restore' | 'manual';
export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'streaming' | 'completed' | 'aborted' | 'error';

export interface Session {
  id: string;
  title: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  activeVersionId: string | null;
  latestVersionNumber: number;
  providerId: string | null;
  modelName: string | null;
  ownerId?: string | null;
  forkedFromShareId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SessionSummary extends Session {
  activeVersionNumber: number | null;
}

export interface Version {
  id: string;
  sessionId: string;
  versionNumber: number;
  parentVersionId: string | null;
  triggerMessageId: string | null;
  source: VersionSource;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  title: string;
  summary: string;
  createdAt: number;
}

export interface VersionFile {
  id: string;
  versionId: string;
  path: string;
  content: string;
  language: string;
  contentHash: string;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
}

export interface Message {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  baseVersionId: string | null;
  resultVersionId: string | null;
  runId?: string | null;
  status: MessageStatus;
  errorMessage: string | null;
  tokenUsage: TokenUsage | null;
  attachments?: MessageAttachment[];
  createdAt: number;
}
