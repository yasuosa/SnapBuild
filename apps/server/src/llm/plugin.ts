import type {
  BackendStack,
  FrontendStack,
  ProviderPluginMeta,
  TestProviderResponse,
  TokenUsage,
} from '@snapbuild/shared';

export interface LLMBaseFile {
  path: string;
  content: string;
  language?: string;
}

export interface LLMHistoryMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  hasResultVersion?: boolean;
}

export interface LLMAttachmentImage {
  id: string;
  name: string;
  relativePath?: string;
  mimeType: string;
  base64: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  /** 沙箱/分享/导出通用的签名虚拟资源路径 /__snap_asset__/<id>/<sig>.<ext> */
  assetUrl?: string;
  isCurrentTurn?: boolean;
}

export interface LLMSessionImageAsset {
  id: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  assetUrl: string;
  isCurrentTurn: boolean;
}

export interface LLMAttachmentTextFile {
  id: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  lineCount: number;
  content: string;
  isCurrentTurn?: boolean;
}

export interface LLMGenerateContext {
  sessionId: string;
  userPrompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  baseFiles: LLMBaseFile[];
  history: LLMHistoryMessage[];
  attachments?: {
    images: LLMAttachmentImage[];
    imageAssets?: LLMSessionImageAsset[];
    textFiles: LLMAttachmentTextFile[];
  };
  errorContext?: {
    message: string;
    stack?: string;
    consoleLogs?: string[];
    autoHeal?: boolean;
  };
}

export interface LLMGenerateRequest {
  systemPrompt: string;
  messages: Array<
    | { role: 'user'; content: string; images?: LLMAttachmentImage[] }
    | { role: 'assistant'; content: string }
  >;
  model: string;
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
  signal: AbortSignal;
  context: LLMGenerateContext;
}

export type LLMStreamChunk =
  | { type: 'reasoning_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'usage'; usage: TokenUsage };

export interface LLMToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export type LLMAgentMessage =
  | { role: 'user'; content: string; images?: LLMAttachmentImage[] }
  | { role: 'assistant'; content: string; toolCalls?: LLMToolCall[] }
  | {
      role: 'tool';
      toolCallId: string;
      toolName: string;
      content: string;
      isError?: boolean;
      images?: LLMAttachmentImage[];
    };

export interface LLMAgentTurnRequest {
  systemPrompt: string;
  messages: LLMAgentMessage[];
  tools: LLMToolDefinition[];
  model: string;
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
  signal: AbortSignal;
  stepIndex: number;
  maxSteps: number;
  context: LLMGenerateContext & {
    availableSkillSlugs?: string[];
    explicitSkillSlugs?: string[];
  };
}

export type LLMAgentChunk =
  | { type: 'reasoning_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_call_delta';
      index: number;
      callId: string;
      name?: string;
      argumentsDelta?: string;
    }
  | { type: 'tool_call_complete'; call: LLMToolCall }
  | { type: 'usage'; usage: TokenUsage };

export interface LLMProviderPlugin {
  meta: ProviderPluginMeta;
  testConnection(
    config: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TestProviderResponse>;
  streamGenerate(req: LLMGenerateRequest): AsyncGenerator<LLMStreamChunk, void, unknown>;
  streamAgentTurn?(req: LLMAgentTurnRequest): AsyncGenerator<LLMAgentChunk, void, unknown>;
}
