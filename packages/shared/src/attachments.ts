export type AttachmentKind = 'image' | 'text';

export interface MessageAttachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  lineCount?: number | null;
  /** 仅 image 附件返回受控访问路径 '/api/attachments/<id>/content' */
  contentUrl?: string;
  createdAt: number;
}

export interface UploadAttachmentsResponse {
  attachments: MessageAttachment[];
  skipped?: Array<{ name: string; reason: string }>;
}
