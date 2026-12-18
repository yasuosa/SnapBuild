/**
 * 会话级内存互斥锁：阻止同一会话并发触发多个生成任务，并支持即时中止。
 */
class SessionLockManager {
  private readonly locks = new Map<string, AbortController>();

  acquire(sessionId: string): AbortController | null {
    if (this.locks.has(sessionId)) {
      return null;
    }
    const controller = new AbortController();
    this.locks.set(sessionId, controller);
    return controller;
  }

  release(sessionId: string, controller: AbortController): void {
    if (this.locks.get(sessionId) === controller) {
      this.locks.delete(sessionId);
    }
  }

  abort(sessionId: string, reason = 'aborted'): boolean {
    const controller = this.locks.get(sessionId);
    if (!controller) {
      return false;
    }
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
    return true;
  }

  isLocked(sessionId: string): boolean {
    return this.locks.has(sessionId);
  }
}

export const sessionLock = new SessionLockManager();
