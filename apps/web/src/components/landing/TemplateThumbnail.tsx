import { cn } from '../../lib/cn';

interface TemplateThumbnailProps {
  templateId: string;
  title: string;
  swatches?: [string, string, string];
  className?: string;
}

/**
 * 为首页精选场景模板提供与目标美学 1:1 对应的精致微缩界面预览，
 * 让用户在点击前即可直观感知 SnapBuild 跨品类的视觉质感跨度，摆脱千篇一律的纯文本灰框。
 */
export function TemplateThumbnail({
  templateId,
  title,
  swatches,
  className,
}: TemplateThumbnailProps) {
  const frameClass = cn(
    'relative h-[126px] w-full overflow-hidden border-b border-[var(--border-subtle)] select-none',
    className,
  );

  // 1. 暖调编辑风精品咖啡旗舰店
  if (templateId === 'editorial-coffee-roastery') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#FAF6F0', color: '#1F1915' }}>
        <div className="flex h-full flex-col justify-between p-3.5">
          <div className="flex items-center justify-between text-[8px] tracking-[0.14em] uppercase opacity-60">
            <span className="font-semibold">SHANYU ROASTERY</span>
            <div className="flex gap-2">
              <span>豆单</span>
              <span>冲煮</span>
              <span>空间</span>
            </div>
          </div>
          <div className="grid grid-cols-12 items-end gap-2.5">
            <div className="col-span-7 space-y-1.5">
              <span
                className="inline-block rounded-full px-1.5 py-0.5 text-[7px] font-medium"
                style={{ backgroundColor: '#EFE5D8', color: '#C25934' }}
              >
                2026 春季微批次
              </span>
              <div className="text-[12.5px] font-semibold leading-[1.2] tracking-tight">
                高海拔单品直火浅烘
              </div>
              <div className="flex items-center gap-1.5 pt-0.5">
                <span
                  className="rounded-full px-2 py-0.5 text-[7.5px] font-medium text-white"
                  style={{ backgroundColor: '#C25934' }}
                >
                  探索豆单
                </span>
                <span className="text-[7.5px] opacity-60">冲煮参数 →</span>
              </div>
            </div>
            <div className="col-span-5 grid grid-cols-2 gap-1.5">
              <div
                className="h-14 rounded-lg p-1.5 flex flex-col justify-end"
                style={{
                  background: 'linear-gradient(155deg, #E7D5C0 0%, #C79972 100%)',
                }}
              >
                <span className="text-[6.5px] font-medium text-[#2A1B12]">耶加雪菲</span>
              </div>
              <div
                className="h-14 rounded-lg p-1.5 flex flex-col justify-end"
                style={{
                  background: 'linear-gradient(155deg, #D9C3AC 0%, #9E6240 100%)',
                }}
              >
                <span className="text-[6.5px] font-medium text-white/95">保山蜜处理</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. 精密暗色量化策略终端
  if (templateId === 'audio-quant-instrument') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#0B0D0F', color: '#F4F4F5' }}>
        <div
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)',
            backgroundSize: '18px 18px',
          }}
        />
        <div className="relative flex h-full flex-col justify-between p-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
              <span className="font-mono text-[8px] tracking-wider text-zinc-400">
                ALPHA-04 · LIVE
              </span>
            </div>
            <span className="rounded bg-[#FF6B2C]/15 px-1.5 py-0.5 font-mono text-[7.5px] font-semibold text-[#FF6B2C]">
              +28.4%
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {[
              { k: 'SHARPE', v: '2.84' },
              { k: 'DRAWDOWN', v: '-3.1%' },
              { k: 'LATENCY', v: '4.2ms' },
            ].map((m) => (
              <div
                key={m.k}
                className="rounded-md border border-white/8 bg-[#14171C]/90 px-2 py-1"
              >
                <div className="font-mono text-[6px] text-zinc-500">{m.k}</div>
                <div className="font-mono text-[9.5px] font-semibold tabular-nums text-zinc-100">
                  {m.v}
                </div>
              </div>
            ))}
          </div>
          <svg viewBox="0 0 240 34" className="h-8 w-full overflow-visible" aria-hidden="true">
            <defs>
              <linearGradient id="quantFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FF6B2C" stopOpacity="0.34" />
                <stop offset="100%" stopColor="#FF6B2C" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path
              d="M0 28 L26 24 L48 26 L76 17 L104 20 L132 11 L160 14 L192 6 L220 9 L240 2 L240 34 L0 34 Z"
              fill="url(#quantFill)"
            />
            <path
              d="M0 28 L26 24 L48 26 L76 17 L104 20 L132 11 L160 14 L192 6 L220 9 L240 2"
              fill="none"
              stroke="#FF6B2C"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    );
  }

  // 3. 高饱和波普独立音乐节票务站
  if (templateId === 'pop-music-festival') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#FFFBEB', color: '#09090B' }}>
        <div className="flex h-full flex-col justify-between p-3.5">
          <div className="flex items-center justify-between">
            <span
              className="rounded border-[1.5px] border-[#09090B] px-1.5 py-0.5 font-mono text-[7.5px] font-bold"
              style={{ backgroundColor: '#FACC15', boxShadow: '2px 2px 0 #09090B' }}
            >
              DAY 1-3 · LIVE
            </span>
            <span
              className="rounded border-[1.5px] border-[#09090B] px-1.5 py-0.5 text-[7.5px] font-bold text-white"
              style={{ backgroundColor: '#2563EB', boxShadow: '2px 2px 0 #09090B' }}
            >
              早鸟票开抢
            </span>
          </div>
          <div className="grid grid-cols-12 items-end gap-2">
            <div className="col-span-7 space-y-1">
              <div className="font-display text-[14px] font-extrabold leading-none tracking-tight">
                SOUNDWAVE
              </div>
              <div className="text-[8.5px] font-semibold text-zinc-700">
                18 组独立乐队 · 三大舞台
              </div>
            </div>
            <div className="col-span-5 flex gap-1.5">
              <div
                className="flex-1 rounded-md border-[1.5px] border-[#09090B] bg-white p-1.5"
                style={{ boxShadow: '2px 2px 0 #09090B' }}
              >
                <div className="text-[6.5px] font-bold text-[#2563EB]">单日票</div>
                <div className="font-mono text-[9.5px] font-extrabold">¥268</div>
              </div>
              <div
                className="flex-1 rounded-md border-[1.5px] border-[#09090B] p-1.5"
                style={{ backgroundColor: '#FACC15', boxShadow: '2px 2px 0 #09090B' }}
              >
                <div className="text-[6.5px] font-bold">VIP 联票</div>
                <div className="font-mono text-[9.5px] font-extrabold">¥598</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 4. 编辑报刊网格全栈内容工作台
  if (templateId === 'fullstack-editorial-studio') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#F6F3EC', color: '#141413' }}>
        <div className="flex h-full flex-col justify-between p-3.5">
          <div className="flex items-center justify-between border-b border-[#141413]/20 pb-1.5">
            <span className="text-[9px] font-semibold tracking-tight">THE STUDIO DESK</span>
            <span className="font-mono text-[7px] text-[#141413]/60">FASTAPI · REST</span>
          </div>
          <div className="grid flex-1 grid-cols-3 gap-2 pt-2">
            {[
              { col: '选题池', count: '4', accent: '#141413' },
              { col: '撰稿中', count: '3', accent: '#C25934' },
              { col: '已刊发', count: '9', accent: '#2F5D46' },
            ].map((lane) => (
              <div
                key={lane.col}
                className="flex flex-col justify-between rounded border border-[#141413]/15 bg-white/75 p-1.5"
              >
                <div className="flex items-center justify-between text-[7px] font-medium">
                  <span>{lane.col}</span>
                  <span className="font-mono opacity-60">{lane.count}</span>
                </div>
                <div className="space-y-1">
                  <div className="h-1.5 w-full rounded-full bg-[#141413]/14" />
                  <div
                    className="h-1.5 w-2/3 rounded-full opacity-75"
                    style={{ backgroundColor: lane.accent }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // 5. Vue 3 山野森系专注手账
  if (templateId === 'vue-botanical-focus') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#F3F5EE', color: '#1C2B22' }}>
        <div className="flex h-full items-center justify-between gap-3 px-4 py-3">
          <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
            <svg viewBox="0 0 64 64" className="h-full w-full -rotate-90" aria-hidden="true">
              <circle cx="32" cy="32" r="26" fill="none" stroke="#DCE5D7" strokeWidth="4.5" />
              <circle
                cx="32"
                cy="32"
                r="26"
                fill="none"
                stroke="#2F5D46"
                strokeWidth="4.5"
                strokeDasharray="163"
                strokeDashoffset="42"
                strokeLinecap="round"
              />
            </svg>
            <span className="absolute font-mono text-[10.5px] font-semibold tabular-nums text-[#2F5D46]">
              24:18
            </span>
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[8.5px] font-semibold text-[#2F5D46]">深度专注中</span>
              <span className="rounded-full bg-[#DFE7DA] px-1.5 py-0.5 font-mono text-[6.5px] text-[#2F5D46]">
                3/4 番茄
              </span>
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 rounded bg-white/80 px-2 py-1 text-[7.5px]">
                <span className="h-2 w-2 rounded-full bg-[#2F5D46]" />
                <span className="truncate">整理春季产品体验走查</span>
              </div>
              <div className="flex items-center gap-1.5 rounded bg-white/60 px-2 py-1 text-[7.5px] opacity-70">
                <span className="h-2 w-2 rounded-full border border-[#2F5D46]/50" />
                <span className="truncate">撰写迭代复盘笔记</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 6. 暗调石墨建筑事务所作品集
  if (templateId === 'html-architecture-gallery') {
    return (
      <div className={frameClass} style={{ backgroundColor: '#111214', color: '#F2EFEA' }}>
        <div className="flex h-full flex-col justify-between p-3.5">
          <div className="flex items-center justify-between text-[7.5px] tracking-[0.18em] uppercase text-[#C8B69E]/80">
            <span>ATELIER KŌ</span>
            <span>01 / 06</span>
          </div>
          <div className="grid grid-cols-12 items-end gap-2">
            <div className="col-span-5 space-y-1">
              <div className="text-[11px] font-medium leading-tight tracking-tight text-[#F2EFEA]">
                光影与混凝土的空间诗学
              </div>
              <div className="h-px w-8 bg-[#C8B69E]/60" />
            </div>
            <div className="col-span-7 grid grid-cols-2 gap-1.5">
              <div
                className="h-14 rounded-sm border border-[#C8B69E]/20 p-1.5 flex items-end"
                style={{
                  background: 'linear-gradient(160deg, #2B2D33 0%, #17181C 100%)',
                }}
              >
                <span className="font-mono text-[6.5px] text-[#C8B69E]">美术馆 · 2025</span>
              </div>
              <div
                className="h-14 rounded-sm border border-[#C8B69E]/20 p-1.5 flex items-end"
                style={{
                  background: 'linear-gradient(160deg, #3A352E 0%, #1B1917 100%)',
                }}
              >
                <span className="font-mono text-[6.5px] text-[#C8B69E]">滨海礼堂</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 通用兜底（自定义市场模板）
  const [c1, c2, c3] = swatches ?? ['#18181B', '#27272A', '#3B82F6'];
  return (
    <div
      className={frameClass}
      style={{
        background: `linear-gradient(135deg, ${c1} 0%, ${c2} 100%)`,
      }}
    >
      <div
        className="pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full blur-2xl opacity-35"
        style={{ backgroundColor: c3 }}
      />
      <div className="relative flex h-full flex-col justify-between p-3.5">
        <div className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-white/35" />
          <span className="h-1.5 w-1.5 rounded-full bg-white/20" />
          <span className="h-1.5 w-1.5 rounded-full bg-white/15" />
        </div>
        <div className="space-y-1.5">
          <div className="truncate text-[12px] font-semibold text-white/95">{title}</div>
          <div className="flex gap-1.5">
            <span className="h-1.5 w-12 rounded-full bg-white/25" />
            <span className="h-1.5 w-8 rounded-full opacity-75" style={{ backgroundColor: c3 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
