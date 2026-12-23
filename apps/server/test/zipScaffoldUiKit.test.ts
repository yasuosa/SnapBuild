import { test } from 'node:test';
import assert from 'node:assert/strict';
import { augmentExportFilesWithScaffold } from '../src/services/zipScaffold.ts';

test('augmentExportFilesWithScaffold materializes builtin UI Kit files transitively and adds Radix/ecosystem dependencies', () => {
  const appTsx = `import React from 'react';
import confetti from 'canvas-confetti';
import { useReactTable, getCoreRowModel } from '@tanstack/react-table';
import { Button } from '@/components/ui/button';
import { CommandDialog, CommandInput, CommandList, CommandItem } from '@/components/ui/command';

export default function App() {
  void confetti;
  void useReactTable;
  void getCoreRowModel;
  return (
    <div className="min-h-screen bg-background text-foreground p-6">
      <Button>打开命令面板</Button>
      <CommandDialog open={false}>
        <CommandInput placeholder="搜索..." />
        <CommandList>
          <CommandItem>新建项目</CommandItem>
        </CommandList>
      </CommandDialog>
    </div>
  );
}
`;

  const exported = augmentExportFilesWithScaffold({
    files: [{ path: 'src/App.tsx', content: appTsx }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: 'Command Studio',
  });

  const byPath = new Map(exported.map((f) => [f.path, String(f.content)]));

  // 直接依赖与传递依赖（command -> dialog -> lib/utils）均已自动物化
  assert.ok(byPath.has('src/components/ui/button.tsx'));
  assert.ok(byPath.has('src/components/ui/command.tsx'));
  assert.ok(byPath.has('src/components/ui/dialog.tsx'));
  assert.ok(byPath.has('src/lib/utils.ts'));

  // package.json 自动补全所有 Radix 原语与生态库依赖
  const pkgJson = JSON.parse(byPath.get('package.json') ?? '{}') as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.ok(pkgJson.dependencies['@radix-ui/react-slot']);
  assert.ok(pkgJson.dependencies['@radix-ui/react-dialog']);
  assert.ok(pkgJson.dependencies['class-variance-authority']);
  assert.ok(pkgJson.dependencies['cmdk']);
  assert.ok(pkgJson.dependencies['clsx']);
  assert.ok(pkgJson.dependencies['tailwind-merge']);
  assert.ok(pkgJson.dependencies['lucide-react']);
  assert.ok(pkgJson.dependencies['@tanstack/react-table']);
  assert.ok(pkgJson.dependencies['canvas-confetti']);
  assert.ok(pkgJson.devDependencies['@types/canvas-confetti']);

  // 默认 src/index.css 含 v0/shadcn 语义变量与 @custom-variant dark
  const indexCss = byPath.get('src/index.css') ?? '';
  assert.match(indexCss, /@custom-variant dark/);
  assert.match(indexCss, /--color-background:\s*var\(--background\)/);
});

test('augmentExportFilesWithScaffold never overwrites custom workspace UI Kit files and respects fullstack frontend/ prefix', () => {
  const customButton = `export function Button({ children }: { children: React.ReactNode }) {
  return <button data-custom="workspace-override">{children}</button>;
}
`;
  const appTsx = `import React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
export default function App() {
  return <div className="bg-background"><Button>自定义按钮</Button><Badge>内置徽章</Badge></div>;
}
`;

  const exported = augmentExportFilesWithScaffold({
    files: [
      { path: 'frontend/src/App.tsx', content: appTsx },
      { path: 'frontend/src/components/ui/button.tsx', content: customButton },
    ],
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
    entryFile: 'frontend/src/App.tsx',
    title: 'Fullstack UI Kit App',
  });

  const byPath = new Map(exported.map((f) => [f.path, String(f.content)]));
  assert.equal(byPath.get('frontend/src/components/ui/button.tsx'), customButton);
  assert.ok(byPath.has('frontend/src/components/ui/badge.tsx'));
  assert.ok(byPath.has('frontend/src/lib/utils.ts'));
  assert.ok(byPath.has('frontend/package.json'));
});

test('augmentExportFilesWithScaffold materializes MIT motion primitives transitively and adds animation dependencies & keyframes', () => {
  const appTsx = `import React from 'react';
import NumberFlow from '@number-flow/react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import { BentoGrid, BentoCard } from '@/components/motion/bento-grid';
import { MagicCard } from '@/components/motion/magic-card';
import { Marquee } from '@/components/motion/marquee';
import { TextEffect } from '@/components/motion/text-effect';
import { TextureCard } from '@/components/motion/texture-card';

export default function App() {
  const [listRef] = useAutoAnimate<HTMLDivElement>();
  return (
    <div ref={listRef} className="min-h-screen bg-background text-foreground p-6">
      <TextEffect>SnapBuild 2.0</TextEffect>
      <NumberFlow value={1280} />
      <Marquee><span>Partner A</span></Marquee>
      <MagicCard><TextureCard>Card</TextureCard></MagicCard>
      <BentoGrid>
        <BentoCard name="Fast" description="Instant preview" href="#" cta="Try" className="col-span-3" background={<div />} Icon={() => null} />
      </BentoGrid>
    </div>
  );
}
`;

  const exported = augmentExportFilesWithScaffold({
    files: [{ path: 'src/App.tsx', content: appTsx }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: 'Motion Kit Showcase',
  });

  const byPath = new Map(exported.map((f) => [f.path, String(f.content)]));
  assert.ok(byPath.has('src/components/motion/bento-grid.tsx'));
  assert.ok(byPath.has('src/components/motion/magic-card.tsx'));
  assert.ok(byPath.has('src/components/motion/marquee.tsx'));
  assert.ok(byPath.has('src/components/motion/text-effect.tsx'));
  assert.ok(byPath.has('src/components/motion/texture-card.tsx'));
  // bento-grid 传递依赖 button 与 lib/utils
  assert.ok(byPath.has('src/components/ui/button.tsx'));
  assert.ok(byPath.has('src/lib/utils.ts'));

  const pkgJson = JSON.parse(byPath.get('package.json') ?? '{}') as {
    dependencies: Record<string, string>;
  };
  assert.ok(pkgJson.dependencies['framer-motion']);
  assert.ok(pkgJson.dependencies['@number-flow/react']);
  assert.ok(pkgJson.dependencies['@formkit/auto-animate']);
  assert.ok(pkgJson.dependencies['lucide-react']);

  const indexCss = byPath.get('src/index.css') ?? '';
  assert.match(indexCss, /@keyframes marquee/);
  assert.match(indexCss, /--animate-shimmer-slide/);
});
