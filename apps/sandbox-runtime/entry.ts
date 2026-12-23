import * as React from 'react';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as ReactJsxDevRuntime from 'react/jsx-dev-runtime';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as LucideReact from 'lucide-react';
import * as Recharts from 'recharts';
import * as Clsx from 'clsx';
import * as TailwindMerge from 'tailwind-merge';
import * as ClassVarianceAuthority from 'class-variance-authority';
// 使用带模板编译器的完整浏览器运行时，确保 Vue 3 template 字符串可离线渲染
import * as Vue from 'vue/dist/vue.esm-browser.prod.js';
import * as FramerMotion from 'framer-motion';
import * as DateFns from 'date-fns';
import * as Zod from 'zod';
import * as TanstackReactTable from '@tanstack/react-table';
import confetti from 'canvas-confetti';
import useEmblaCarousel from 'embla-carousel-react';
import * as Sonner from 'sonner';
import * as Cmdk from 'cmdk';
import * as Vaul from 'vaul';
import * as NumberFlowReact from '@number-flow/react';
import * as AutoAnimateCore from '@formkit/auto-animate';
import * as AutoAnimateReact from '@formkit/auto-animate/react';
import * as AutoAnimateVue from '@formkit/auto-animate/vue';

declare global {
  interface Window {
    __SNAP_VENDOR__: Record<string, unknown>;
  }
}

window.__SNAP_VENDOR__ = {
  react: React,
  'react/jsx-runtime': ReactJsxRuntime,
  'react/jsx-dev-runtime': ReactJsxDevRuntime,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'lucide-react': LucideReact,
  recharts: Recharts,
  clsx: Clsx,
  'tailwind-merge': TailwindMerge,
  'class-variance-authority': ClassVarianceAuthority,
  vue: Vue,
  'framer-motion': FramerMotion,
  'date-fns': DateFns,
  zod: Zod,
  '@tanstack/react-table': TanstackReactTable,
  'canvas-confetti': confetti,
  'embla-carousel-react': useEmblaCarousel,
  sonner: Sonner,
  cmdk: Cmdk,
  vaul: Vaul,
  // 标注 __esModule: true 确保 esbuild CJS 互操作同时正确解析 default 导入（如 import NumberFlow from '@number-flow/react'）与命名导出
  '@number-flow/react': Object.assign({ __esModule: true }, NumberFlowReact),
  '@formkit/auto-animate': Object.assign({ __esModule: true }, AutoAnimateCore),
  '@formkit/auto-animate/react': Object.assign({ __esModule: true }, AutoAnimateReact),
  '@formkit/auto-animate/vue': Object.assign({ __esModule: true }, AutoAnimateVue),
};
