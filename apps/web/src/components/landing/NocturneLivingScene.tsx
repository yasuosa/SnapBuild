import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';

export type NocturneSceneVariant = 'tree' | 'cliff' | 'horizon';

export interface NocturneLivingSceneProps {
  /** 1080p 电影实景视频路径；留空或处于弱网省流模式时自动切换为零抖动高清微动模式 */
  videoSrc?: string;
  /** 与视频首帧 1:1 像素对齐的 16:9 静态封面（首帧瞬开零黑屏、弱网与减少动态偏好兜底） */
  posterSrc: string;
  variant: NocturneSceneVariant;
  /** 首屏高优预加载，非首屏按需加载并在进入视口时自动播放、离开视口自动暂停 */
  priority?: boolean;
  className?: string;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
}

function isConstrainedNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!conn) return false;
  if (conn.saveData) return true;
  // 仅在真正极慢网络（2g / slow-2g）或省流模式下停用首屏视频，避免 Chrome 冷启动把本地或常规网络误判为 3g
  return conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g';
}

interface AmbientSpore {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  life: number;
  maxLife: number;
  alpha: number;
  warmth: number;
  star: boolean;
}

function createSpore(
  width: number,
  height: number,
  variant: NocturneSceneVariant,
  scatter: boolean,
): AmbientSpore {
  const maxLife = 6.5 + Math.random() * 7.5;
  const star = Math.random() > 0.68;

  if (variant === 'cliff') {
    // 悬崖垂蔓场景：清晰暖金微光星尘从受光苔藓冠部缓缓向左下方幽暗夜空飘落
    const x = scatter
      ? width * (0.28 + Math.random() * 0.68)
      : width * (0.46 + Math.random() * 0.5);
    const y = scatter
      ? height * (0.06 + Math.random() * 0.86)
      : height * (0.04 + Math.random() * 0.36);
    return {
      x,
      y,
      r: star ? 2.2 + Math.random() * 1.6 : 1.2 + Math.random() * 1.8,
      vx: -(8 + Math.random() * 10),
      vy: 9 + Math.random() * 11,
      swayAmp: 7 + Math.random() * 12,
      swayFreq: 0.45 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      life: scatter ? Math.random() * maxLife : 0,
      maxLife,
      alpha: 0.62 + Math.random() * 0.34,
      warmth: Math.random(),
      star,
    };
  }

  if (variant === 'tree') {
    // 弱网降级时的首屏玉兰花树：轻柔樱粉与暖白微光花尘自右侧花冠向左下方夜空漂移
    const x = scatter
      ? width * (0.22 + Math.random() * 0.74)
      : width * (0.52 + Math.random() * 0.44);
    const y = scatter
      ? height * (0.14 + Math.random() * 0.78)
      : height * (0.14 + Math.random() * 0.42);
    return {
      x,
      y,
      r: star ? 2.1 + Math.random() * 1.6 : 1.3 + Math.random() * 1.8,
      vx: -(12 + Math.random() * 14),
      vy: 6 + Math.random() * 9,
      swayAmp: 8 + Math.random() * 14,
      swayFreq: 0.48 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      life: scatter ? Math.random() * maxLife : 0,
      maxLife,
      alpha: 0.58 + Math.random() * 0.34,
      warmth: Math.random(),
      star,
    };
  }

  // 终章石阶地平线：清晰暖香槟金流光孢子与星点从受光苔藓石阶清晰升腾入夜空
  const x = width * (0.2 + Math.random() * 0.78);
  const y = scatter
    ? height * (0.12 + Math.random() * 0.8)
    : height * (0.5 + Math.random() * 0.44);
  return {
    x,
    y,
    r: star ? 2.2 + Math.random() * 1.7 : 1.2 + Math.random() * 1.8,
    vx: -(3 + Math.random() * 5),
    vy: -(11 + Math.random() * 13),
    swayAmp: 8 + Math.random() * 14,
    swayFreq: 0.45 + Math.random() * 0.6,
    phase: Math.random() * Math.PI * 2,
    life: scatter ? Math.random() * maxLife : 0,
    maxLife,
    alpha: 0.64 + Math.random() * 0.34,
    warmth: Math.random(),
    star,
  };
}

/**
 * 1080p 电影实景背景组件：
 * - 视频模式：双缓冲交替淡入淡出（Dual-Buffer Crossfade），主轨首播就绪后再挂载备用轨 src，
 *   避免首屏并发抢占带宽，同时消除循环尾帧接缝与浏览器回绕跳帧。
 * - 高清零抖动微动模式（无 videoSrc 或命中弱网/省流模式）：底图 0px 像素锁死，
 *   仅叠加清晰可辨的流光星点与四角星芒漂移。
 */
export function NocturneLivingScene({
  videoSrc,
  posterSrc,
  variant,
  priority = false,
  className,
}: NocturneLivingSceneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [constrainedNet, setConstrainedNet] = useState<boolean>(() => isConstrainedNetwork());
  const [videoFailed, setVideoFailed] = useState(false);
  // 延迟挂载备用轨 B 的视频源，避免首屏加载时与主轨 A 同时拉取两份视频流
  const [standbyArmed, setStandbyArmed] = useState(false);

  const effectiveVideoSrc = videoSrc && !constrainedNet && !videoFailed ? videoSrc : undefined;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduceMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReduceMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    if (!conn?.addEventListener) return;
    const onNetChange = () => setConstrainedNet(isConstrainedNetwork());
    conn.addEventListener('change', onNetChange);
    return () => conn.removeEventListener?.('change', onNetChange);
  }, []);

  useEffect(() => {
    setVideoFailed(false);
    setStandbyArmed(false);
  }, [videoSrc]);

  useEffect(() => {
    setStandbyArmed(false);
  }, [effectiveVideoSrc]);

  // 双缓冲视频无缝交叉淡入循环：彻底消除 8s 循环边界的硬切与解码回绕抖动
  useEffect(() => {
    const videoA = videoARef.current;
    const videoB = videoBRef.current;
    const container = containerRef.current;
    if (!effectiveVideoSrc || !videoA || !videoB || !container || reduceMotion) return;

    const FADE_MS = 1100;
    const FADE_LEAD_SEC = 1.35;

    let inView = priority;
    let activeSlot: 'A' | 'B' = 'A';
    let isFading = false;
    let firstFrameShown = false;
    let finishTimer: number | null = null;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let cleanupWaitReady: (() => void) | null = null;
    let disposed = false;

    const clearPending = () => {
      if (finishTimer !== null) {
        window.clearTimeout(finishTimer);
        finishTimer = null;
      }
      if (raf1 !== null) {
        window.cancelAnimationFrame(raf1);
        raf1 = null;
      }
      if (raf2 !== null) {
        window.cancelAnimationFrame(raf2);
        raf2 = null;
      }
      if (cleanupWaitReady) {
        cleanupWaitReady();
        cleanupWaitReady = null;
      }
    };

    const initVideo = (el: HTMLVideoElement, zIndex: string) => {
      el.muted = true;
      el.defaultMuted = true;
      el.loop = false;
      el.style.zIndex = zIndex;
      el.style.transition = 'none';
      el.style.opacity = '0';
    };

    initVideo(videoA, '1');
    initVideo(videoB, '2');

    const safePlay = (el: HTMLVideoElement) => {
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // 浏览器策略受限时平滑保留静态高清首帧封面
        });
      }
    };

    const getPair = () =>
      activeSlot === 'A'
        ? { active: videoA, standby: videoB, nextSlot: 'B' as const }
        : { active: videoB, standby: videoA, nextSlot: 'A' as const };

    const revealFirstFrame = () => {
      if (firstFrameShown || disposed) return;
      firstFrameShown = true;
      videoA.style.transition = 'opacity 500ms ease';
      videoA.style.opacity = '1';
      // 主轨首帧开始播放后再从本地 HTTP 强缓存武装备用轨
      setStandbyArmed(true);
    };

    const triggerCrossfade = () => {
      if (disposed || !inView || isFading) return;
      const { active, standby, nextSlot } = getPair();
      isFading = true;

      active.style.zIndex = '1';
      active.style.transition = 'none';
      active.style.opacity = '1';

      standby.style.zIndex = '2';
      standby.style.transition = 'none';
      standby.style.opacity = '0';

      if (!standby.getAttribute('src')) {
        standby.src = effectiveVideoSrc;
      }

      try {
        standby.currentTime = 0;
      } catch {
        // 尚未可 seek 时直接从头播
      }

      const beginFadeIn = () => {
        if (disposed || !inView) return;
        raf1 = window.requestAnimationFrame(() => {
          if (disposed) return;
          raf2 = window.requestAnimationFrame(() => {
            if (disposed) return;
            standby.style.transition = `opacity ${FADE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
            standby.style.opacity = '1';
          });
        });

        finishTimer = window.setTimeout(() => {
          if (disposed) return;
          active.pause();
          try {
            active.currentTime = 0;
          } catch {
            // ignore
          }
          active.style.transition = 'none';
          active.style.opacity = '0';
          activeSlot = nextSlot;
          isFading = false;
          finishTimer = null;
        }, FADE_MS + 100);
      };

      if (standby.readyState >= 2) {
        safePlay(standby);
        beginFadeIn();
      } else {
        const onReady = () => {
          if (cleanupWaitReady) {
            cleanupWaitReady();
            cleanupWaitReady = null;
          }
          beginFadeIn();
        };
        standby.addEventListener('playing', onReady, { once: true });
        cleanupWaitReady = () => standby.removeEventListener('playing', onReady);
        safePlay(standby);
      }
    };

    const handleTimeUpdate = (slot: 'A' | 'B') => () => {
      if (disposed || !inView || isFading || slot !== activeSlot) return;
      const el = slot === 'A' ? videoA : videoB;
      if (!Number.isFinite(el.duration) || el.duration < 2.6) return;
      const lead = Math.min(FADE_LEAD_SEC, el.duration * 0.22);
      if (el.currentTime >= el.duration - lead) {
        triggerCrossfade();
      }
    };

    const handleEnded = (slot: 'A' | 'B') => () => {
      if (disposed || !inView || slot !== activeSlot) return;
      if (!isFading) {
        triggerCrossfade();
      }
    };

    const onAPlay = () => revealFirstFrame();
    const onATime = handleTimeUpdate('A');
    const onBTime = handleTimeUpdate('B');
    const onAEnd = handleEnded('A');
    const onBEnd = handleEnded('B');

    videoA.addEventListener('playing', onAPlay);
    videoA.addEventListener('timeupdate', onATime);
    videoB.addEventListener('timeupdate', onBTime);
    videoA.addEventListener('ended', onAEnd);
    videoB.addEventListener('ended', onBEnd);

    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries[0]?.isIntersecting ?? false;
        inView = visible;
        const { active, standby } = getPair();
        if (visible) {
          if (isFading) {
            clearPending();
            isFading = false;
            standby.pause();
            standby.style.transition = 'none';
            standby.style.opacity = '0';
          }
          if (firstFrameShown) {
            active.style.opacity = '1';
          }
          safePlay(active);
        } else {
          clearPending();
          if (isFading) {
            isFading = false;
            standby.style.transition = 'none';
            standby.style.opacity = '0';
          }
          videoA.pause();
          videoB.pause();
        }
      },
      { threshold: 0.05 },
    );

    io.observe(container);
    if (priority) {
      safePlay(videoA);
    }

    return () => {
      disposed = true;
      clearPending();
      io.disconnect();
      videoA.removeEventListener('playing', onAPlay);
      videoA.removeEventListener('timeupdate', onATime);
      videoB.removeEventListener('timeupdate', onBTime);
      videoA.removeEventListener('ended', onAEnd);
      videoB.removeEventListener('ended', onBEnd);
      videoA.pause();
      videoB.pause();
    };
  }, [priority, reduceMotion, effectiveVideoSrc]);

  // 高清零抖动光学微动模式（悬崖垂蔓、终章石阶以及弱网降级首屏）：底图零像素位移，渲染清晰锐利的流光星尘
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (effectiveVideoSrc || !canvas || !container || reduceMotion) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId: number | null = null;
    let inView = false;
    let lastTs = 0;
    let spores: AmbientSpore[] = [];

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = width < 640 ? 22 : 38;
      if (spores.length === 0) {
        spores = Array.from({ length: count }, () => createSpore(width, height, variant, true));
      }
    };

    const draw = (ts: number) => {
      if (!inView) {
        rafId = null;
        return;
      }
      const dt = lastTs === 0 ? 0.016 : Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < spores.length; i++) {
        const s = spores[i];
        s.life += dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;

        if (s.life >= s.maxLife || s.y < -20 || s.y > height + 20 || s.x < -20) {
          spores[i] = createSpore(width, height, variant, false);
          continue;
        }

        const progress = s.life / s.maxLife;
        const fadeIn = Math.min(1, progress / 0.16);
        const fadeOut = Math.min(1, (1 - progress) / 0.24);
        const twinkle = 0.65 + 0.35 * Math.sin(ts * 0.0028 + s.phase);
        const alpha = s.alpha * fadeIn * fadeOut * twinkle;
        const drawX = s.x + Math.sin(s.life * s.swayFreq + s.phase) * s.swayAmp;

        const rColor = 255;
        const gColor = variant === 'tree' ? Math.round(218 + s.warmth * 22) : Math.round(236 + s.warmth * 14);
        const bColor = variant === 'tree' ? Math.round(226 + s.warmth * 24) : Math.round(190 + s.warmth * 50);

        const glowRadius = s.r * 3.4;
        const grad = ctx.createRadialGradient(drawX, s.y, 0, drawX, s.y, glowRadius);
        grad.addColorStop(0, `rgba(255, 252, 240, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.28, `rgba(${rColor}, ${gColor}, ${bColor}, ${(alpha * 0.58).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rColor}, ${gColor}, ${bColor}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(drawX, s.y, glowRadius, 0, Math.PI * 2);
        ctx.fill();

        if (s.star && alpha > 0.35) {
          const arm = s.r * 2.5;
          ctx.strokeStyle = `rgba(255, 250, 232, ${(alpha * 0.82).toFixed(3)})`;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(drawX - arm, s.y);
          ctx.lineTo(drawX + arm, s.y);
          ctx.moveTo(drawX, s.y - arm);
          ctx.lineTo(drawX, s.y + arm);
          ctx.stroke();
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    const start = () => {
      if (rafId !== null) return;
      lastTs = 0;
      rafId = window.requestAnimationFrame(draw);
    };

    const stop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const io = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? false;
        if (inView) start();
        else stop();
      },
      { threshold: 0.05 },
    );
    io.observe(container);

    return () => {
      stop();
      io.disconnect();
      ro.disconnect();
    };
  }, [reduceMotion, variant, effectiveVideoSrc]);

  const objectPositionClass =
    variant === 'tree'
      ? 'object-[72%_bottom] sm:object-[64%_bottom]'
      : variant === 'cliff'
        ? 'object-right'
        : 'object-bottom';

  const clarityClass =
    variant === 'tree'
      ? 'brightness-[1.04] contrast-[1.05]'
      : 'brightness-[1.07] contrast-[1.09] saturate-[1.06]';

  return (
    <div
      ref={containerRef}
      className={cn('relative isolate z-0 h-full w-full overflow-hidden bg-black', className)}
    >
      {/* 1:1 像素锁定的 16:9 高清实景底图：首帧瞬显、零缩放抽动 */}
      <img
        src={posterSrc}
        alt=""
        fetchPriority={priority ? 'high' : undefined}
        className={cn('h-full w-full object-cover select-none', objectPositionClass, clarityClass)}
      />

      {/* 视频模式：双缓冲 1080p 无缝交叉淡入循环（备用轨 B 延后挂载，杜绝首屏重复拉流） */}
      {effectiveVideoSrc && !reduceMotion && (
        <>
          <video
            ref={videoARef}
            src={effectiveVideoSrc}
            muted
            playsInline
            preload={priority ? 'auto' : 'metadata'}
            disablePictureInPicture
            aria-hidden="true"
            onError={() => setVideoFailed(true)}
            className={cn(
              'pointer-events-none absolute inset-0 h-full w-full object-cover select-none',
              objectPositionClass,
              clarityClass,
            )}
          />
          <video
            ref={videoBRef}
            src={standbyArmed ? effectiveVideoSrc : undefined}
            muted
            playsInline
            preload={standbyArmed ? 'metadata' : 'none'}
            disablePictureInPicture
            aria-hidden="true"
            onError={() => setVideoFailed(true)}
            className={cn(
              'pointer-events-none absolute inset-0 h-full w-full object-cover select-none',
              objectPositionClass,
              clarityClass,
            )}
          />
        </>
      )}

      {/* 高清光学微动模式：移除大雾斑保持景物锐利，仅保留清晰流光星尘 */}
      {!effectiveVideoSrc && !reduceMotion && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
      )}
    </div>
  );
}
