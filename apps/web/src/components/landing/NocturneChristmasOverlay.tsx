import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';

export interface NocturneChristmasOverlayProps {
  enabled: boolean;
  /** 当滚动至暖石浅色画廊（第三幕）时自动调低雪花不透明度，保证画册阅读与摄影清晰度 */
  lightSurface: boolean;
}

interface SnowCrystal {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  kind: 'crystal' | 'flurry';
}

interface StarGlint {
  x: number;
  y: number;
  size: number;
  phase: number;
  speed: number;
  maxAlpha: number;
  warm: boolean;
}

function spawnFlake(
  width: number,
  height: number,
  kind: 'crystal' | 'flurry',
  scatterY: boolean,
): SnowCrystal {
  const isCrystal = kind === 'crystal';
  return {
    x: Math.random() * (width + 80) - 40,
    y: scatterY ? Math.random() * height : -(14 + Math.random() * 60),
    r: isCrystal ? 5.8 + Math.random() * 5.2 : 1.5 + Math.random() * 2.1,
    vx: -(10 + Math.random() * 14),
    vy: isCrystal ? 22 + Math.random() * 20 : 28 + Math.random() * 34,
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() > 0.5 ? 1 : -1) * (0.25 + Math.random() * 0.45),
    swayAmp: isCrystal ? 14 + Math.random() * 18 : 8 + Math.random() * 14,
    swayFreq: 0.45 + Math.random() * 0.65,
    phase: Math.random() * Math.PI * 2,
    alpha: isCrystal ? 0.68 + Math.random() * 0.26 : 0.52 + Math.random() * 0.36,
    kind,
  };
}

function spawnStarGlint(width: number, height: number): StarGlint {
  return {
    x: Math.random() * width,
    y: Math.random() * height * 0.85,
    size: 5 + Math.random() * 9,
    phase: Math.random() * Math.PI * 2,
    speed: 0.9 + Math.random() * 1.4,
    maxAlpha: 0.45 + Math.random() * 0.42,
    warm: Math.random() > 0.28,
  };
}

function drawSixPointSnowflake(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  angle: number,
  alpha: number,
  lightSurface: boolean,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  const strokeColor = lightSurface
    ? `rgba(182, 158, 118, ${(alpha * 0.48).toFixed(3)})`
    : `rgba(248, 252, 255, ${alpha.toFixed(3)})`;
  const glowColor = lightSurface
    ? `rgba(196, 168, 122, ${(alpha * 0.16).toFixed(3)})`
    : `rgba(220, 238, 255, ${(alpha * 0.32).toFixed(3)})`;

  // 轻柔冷白外晕，让雪花晶体在暗夜背景下清晰锐利
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.35);
  halo.addColorStop(0, glowColor);
  halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.35, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = Math.max(0.95, r * 0.125);
  ctx.lineCap = 'round';

  const branchPos = r * 0.56;
  const branchLen = r * 0.34;
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    // 两侧对称 V 形冰晶分叉
    ctx.moveTo(0, -branchPos);
    ctx.lineTo(-branchLen * 0.65, -(branchPos + branchLen * 0.68));
    ctx.moveTo(0, -branchPos);
    ctx.lineTo(branchLen * 0.65, -(branchPos + branchLen * 0.68));
    ctx.stroke();
  }

  // 晶体高光中心点
  ctx.fillStyle = strokeColor;
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1.1, r * 0.15), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  alpha: number,
  warm: boolean,
) {
  ctx.save();
  ctx.translate(x, y);

  const coreRgb = warm ? '255, 232, 176' : '240, 248, 255';
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 1.1);
  glow.addColorStop(0, `rgba(${coreRgb}, ${(alpha * 0.85).toFixed(3)})`);
  glow.addColorStop(0.35, `rgba(${coreRgb}, ${(alpha * 0.24).toFixed(3)})`);
  glow.addColorStop(1, `rgba(${coreRgb}, 0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, size * 1.1, 0, Math.PI * 2);
  ctx.fill();

  // 锐利四角星芒射线
  ctx.fillStyle = `rgba(255, 252, 242, ${alpha.toFixed(3)})`;
  const inner = Math.max(0.7, size * 0.11);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.quadraticCurveTo(inner * 0.6, -inner * 0.6, size, 0);
  ctx.quadraticCurveTo(inner * 0.6, inner * 0.6, 0, size);
  ctx.quadraticCurveTo(-inner * 0.6, inner * 0.6, -size, 0);
  ctx.quadraticCurveTo(-inner * 0.6, -inner * 0.6, 0, -size);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * 圣诞节全画幅高级暗夜飘雪与暖香槟金星芒特效层：
 * - 清晰 6 瓣晶体雪花 + 多景深雪粒 + 四角圣诞星芒闪烁；
 * - 全程 pointer-events-none、自动响应系统减少动态偏好与页面可见性暂停；
 * - 滚入第三幕浅色暖石画廊时自动柔和衰减，兼顾节日氛围与画面锐利度。
 */
export function NocturneChristmasOverlay({
  enabled,
  lightSurface,
}: NocturneChristmasOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lightSurfaceRef = useRef(lightSurface);
  lightSurfaceRef.current = lightSurface;
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduceMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReduceMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!enabled || reduceMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId: number | null = null;
    let lastTs = 0;
    let flakes: SnowCrystal[] = [];
    let glints: StarGlint[] = [];
    let surfaceBlend = lightSurfaceRef.current ? 1 : 0;

    const resize = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const compact = width < 768;
      const crystalCount = compact ? 11 : 22;
      const flurryCount = compact ? 28 : 54;
      const glintCount = compact ? 12 : 24;

      if (flakes.length === 0) {
        flakes = [
          ...Array.from({ length: flurryCount }, () => spawnFlake(width, height, 'flurry', true)),
          ...Array.from({ length: crystalCount }, () => spawnFlake(width, height, 'crystal', true)),
        ];
      }
      if (glints.length === 0) {
        glints = Array.from({ length: glintCount }, () => spawnStarGlint(width, height));
      }
    };

    const draw = (ts: number) => {
      if (document.hidden) {
        rafId = null;
        return;
      }
      const dt = lastTs === 0 ? 0.016 : Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      const tSec = ts * 0.001;

      const targetBlend = lightSurfaceRef.current ? 1 : 0;
      surfaceBlend += (targetBlend - surfaceBlend) * Math.min(1, dt * 6);
      const isLight = surfaceBlend > 0.5;
      const darkFactor = 1 - surfaceBlend;

      ctx.clearRect(0, 0, width, height);

      // 1. 暖香槟金与冰白四角圣诞星芒（仅在暗夜幕柔和闪烁）
      if (darkFactor > 0.04) {
        for (let i = 0; i < glints.length; i++) {
          const g = glints[i];
          const wave = Math.max(0, Math.sin(tSec * g.speed + g.phase));
          const intensity = wave * wave * wave; // 锐利星光闪点曲线
          const alpha = g.maxAlpha * intensity * darkFactor;
          if (alpha > 0.04) {
            drawFourPointStar(ctx, g.x, g.y, g.size * (0.72 + 0.35 * wave), alpha, g.warm);
          }
        }
      }

      // 2. 多景深晶体飘雪
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.angle += f.spin * dt;

        if (f.y > height + 24 || f.x < -60) {
          flakes[i] = spawnFlake(width, height, f.kind, false);
          continue;
        }

        const drawX = f.x + Math.sin(tSec * f.swayFreq + f.phase) * f.swayAmp;
        const alphaScale = isLight ? 0.55 : 1;
        const effAlpha = f.alpha * alphaScale;

        if (f.kind === 'crystal') {
          drawSixPointSnowflake(ctx, drawX, f.y, f.r, f.angle, effAlpha, isLight);
        } else {
          const coreColor = isLight
            ? `rgba(170, 152, 122, ${(effAlpha * 0.42).toFixed(3)})`
            : `rgba(255, 255, 255, ${effAlpha.toFixed(3)})`;
          const rimColor = isLight
            ? `rgba(190, 170, 138, ${(effAlpha * 0.12).toFixed(3)})`
            : `rgba(215, 236, 255, ${(effAlpha * 0.28).toFixed(3)})`;

          const grad = ctx.createRadialGradient(drawX, f.y, 0, drawX, f.y, f.r * 2.1);
          grad.addColorStop(0, coreColor);
          grad.addColorStop(0.45, rimColor);
          grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(drawX, f.y, f.r * 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    const start = () => {
      if (rafId !== null) return;
      lastTs = 0;
      rafId = window.requestAnimationFrame(draw);
    };

    const onVisibility = () => {
      if (!document.hidden) start();
      else if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    resize();
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    start();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, reduceMotion]);

  if (!enabled || reduceMotion) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-30 h-full w-full"
    />
  );
}

const GARLAND_LIGHTS = [
  { x: 4, y: 12, delay: '0s', warm: true },
  { x: 11, y: 24, delay: '0.7s', warm: false },
  { x: 19, y: 31, delay: '1.4s', warm: true },
  { x: 27, y: 26, delay: '0.3s', warm: true },
  { x: 35, y: 16, delay: '1.9s', warm: false },
  { x: 43, y: 24, delay: '1.1s', warm: true },
  { x: 51, y: 30, delay: '0.5s', warm: false },
  { x: 59, y: 25, delay: '1.6s', warm: true },
  { x: 67, y: 15, delay: '0.9s', warm: true },
  { x: 75, y: 24, delay: '2.1s', warm: false },
  { x: 83, y: 31, delay: '0.4s', warm: true },
  { x: 91, y: 22, delay: '1.3s', warm: true },
  { x: 96, y: 12, delay: '1.8s', warm: false },
] as const;

/**
 * 首屏顶缘极细暖香槟金圣诞星灯弧链（高克制奢华风，不遮挡顶栏与文字）
 */
export function NocturneChristmasGarland({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-10 h-14 overflow-hidden select-none',
        className,
      )}
    >
      <svg
        viewBox="0 0 1000 56"
        preserveAspectRatio="none"
        className="h-full w-full opacity-55"
      >
        <path
          d="M 0 4 Q 175 44 350 14 Q 510 42 670 14 Q 835 44 1000 6"
          fill="none"
          stroke="rgba(255, 228, 174, 0.22)"
          strokeWidth="0.9"
        />
      </svg>
      {GARLAND_LIGHTS.map((bulb, idx) => (
        <span
          key={idx}
          style={{
            left: `${bulb.x}%`,
            top: `${bulb.y}px`,
            animationDelay: bulb.delay,
          }}
          className={cn(
            'nocturne-fairy-twinkle absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
            bulb.warm
              ? 'bg-[#ffe8b5] shadow-[0_0_12px_3px_rgba(255,220,148,0.75)]'
              : 'bg-[#f4f9ff] shadow-[0_0_10px_2px_rgba(220,238,255,0.68)]',
          )}
        />
      ))}
    </div>
  );
}
