import fs from 'node:fs';

/**
 * 封装带背压与句柄清理的异步文件 Web ReadableStream：
 * - 先校验 signal?.aborted，避免已中止请求仍打开文件描述符；
 * - 在中止、取消或读流错误时主动销毁底层文件流并终止 ReadableStream，杜绝句柄滞留与流永久悬空。
 */
export function createSafeFileWebStream(
  filePath: string,
  signal?: AbortSignal,
  range?: { start: number; end: number },
): ReadableStream<Uint8Array> {
  if (signal?.aborted) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        try {
          controller.close();
        } catch {
          // 忽略已关闭流
        }
      },
    });
  }

  let nodeStream: fs.ReadStream | null = null;
  let onAbort: (() => void) | null = null;

  const cleanup = () => {
    if (onAbort) {
      signal?.removeEventListener('abort', onAbort);
      onAbort = null;
    }
    if (nodeStream && !nodeStream.destroyed) {
      nodeStream.destroy();
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal?.aborted) {
        try {
          controller.close();
        } catch {
          // 忽略已关闭流
        }
        return;
      }

      const stream = range
        ? fs.createReadStream(filePath, { start: range.start, end: range.end })
        : fs.createReadStream(filePath);
      nodeStream = stream;

      onAbort = () => {
        cleanup();
        try {
          controller.error(signal?.reason ?? new Error('Stream aborted'));
        } catch {
          // 忽略已终止流
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      stream.on('data', (chunk: string | Buffer) => {
        try {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            stream.pause();
          }
        } catch {
          cleanup();
        }
      });
      stream.on('end', () => {
        if (onAbort) {
          signal?.removeEventListener('abort', onAbort);
          onAbort = null;
        }
        try {
          controller.close();
        } catch {
          // 忽略已关闭流
        }
      });
      stream.on('error', (err) => {
        cleanup();
        try {
          controller.error(err);
        } catch {
          // 忽略已终止流
        }
      });
      stream.on('close', () => {
        if (onAbort) {
          signal?.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      });
    },
    pull() {
      if (nodeStream && !nodeStream.destroyed && nodeStream.isPaused()) {
        nodeStream.resume();
      }
    },
    cancel() {
      cleanup();
    },
  });
}
