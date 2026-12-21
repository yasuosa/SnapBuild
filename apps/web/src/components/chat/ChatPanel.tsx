import { useEffect, useRef } from 'react';
import { Loader2, MessageSquareText } from 'lucide-react';
import { useStreamStore } from '../../stores/useStreamStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { ChatComposer } from './ChatComposer';
import { ChatMessageItem } from './ChatMessageItem';

export function ChatPanel() {
  const messages = useWorkspaceStore((s) => s.messages);
  const versions = useWorkspaceStore((s) => s.versions);
  const sessionLoading = useWorkspaceStore((s) => s.sessionLoading);
  const pendingApprovalId = useWorkspaceStore((s) => s.pendingApproval?.approvalId ?? null);
  const pendingQuestionId = useWorkspaceStore((s) => s.pendingQuestion?.questionId ?? null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom < 64;
  };

  const scrollToBottom = (force = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (force || pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  };

  useEffect(() => {
    scrollToBottom(false);
  }, [messages.length, pendingApprovalId, pendingQuestionId]);

  // 高频流式增量通过外部订阅 + rAF 合并驱动自动贴底，避免 ChatPanel 随每条 delta 重渲染整个消息列表
  useEffect(() => {
    let rafId: number | null = null;
    const scheduleScroll = () => {
      if (!pinnedToBottomRef.current || rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        scrollToBottom(false);
      });
    };

    const unsubscribe = useStreamStore.subscribe((state, prevState) => {
      if (
        state.streamingText !== prevState.streamingText ||
        state.streamingReasoning !== prevState.streamingReasoning ||
        state.streamingFileOrder.length !== prevState.streamingFileOrder.length ||
        state.liveTraceSteps.length !== prevState.liveTraceSteps.length
      ) {
        scheduleScroll();
      }
    });

    return () => {
      unsubscribe();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  return (
    <section className="flex h-full min-w-0 flex-col bg-[var(--bg-canvas)]">
      {/* 消息流滚动区域 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3.5 py-4 space-y-4"
      >
        {sessionLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在加载会话记录…</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <MessageSquareText className="h-6 w-6 text-[var(--text-muted)]" />
            <p className="text-[13px] font-medium text-[var(--text-primary)]">开始你的对话式构建</p>
            <p className="max-w-xs text-[12px] text-[var(--text-muted)] leading-relaxed">
              描述页面结构、视觉细节或交互逻辑，生成结果将同步渲染在右侧预览画布中。
            </p>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <ChatMessageItem
              key={msg.id}
              message={msg}
              versions={versions}
              isLatestMessage={idx === messages.length - 1}
            />
          ))
        )}
      </div>

      {/* 底部输入器 */}
      <ChatComposer onSubmitted={() => scrollToBottom(true)} />
    </section>
  );
}
