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
};
