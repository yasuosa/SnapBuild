import { useEffect, useState } from 'react';
import { ExternalLink, LogIn, Sparkles, X } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { SkillEditorWorkspace } from './SkillEditorWorkspace';

export function SkillManagerModal() {
  const open = useWorkspaceStore((s) => s.skillsModalOpen);
  const setOpen = useWorkspaceStore((s) => s.setSkillsModalOpen);
  const skills = useWorkspaceStore((s) => s.skills);
  const skillsLoading = useWorkspaceStore((s) => s.skillsLoading);
  const refreshSkills = useWorkspaceStore((s) => s.refreshSkills);
  const setSkills = useWorkspaceStore((s) => s.setSkills);
  const selectedSkillSlugs = useWorkspaceStore((s) => s.selectedSkillSlugs);
  const toggleSkillSlug = useWorkspaceStore((s) => s.toggleSkillSlug);
  const canEditGlobal = useWorkspaceStore((s) => s.canEditGlobal);
  const siteConfig = useWorkspaceStore((s) => s.siteConfig);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const [hasDirtyFile, setHasDirtyFile] = useState(false);

  const isAdmin = canEditGlobal || isAdminSession || user?.role === 'admin';
  const allowUserCustomSkills = siteConfig?.allowUserCustomSkills !== false;
  const allowUserSkillScripts = Boolean(siteConfig?.allowUserSkillScripts);
  const canCreatePersonal = authenticated && allowUserCustomSkills;

  useEffect(() => {
    if (!open) {
      setHasDirtyFile(false);
      return;
    }
    void refreshSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (hasDirtyFile) {
        if (!window.confirm('当前附属文件有未保存修改，确定放弃并关闭吗？')) return;
      }
      setOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, hasDirtyFile, setOpen]);

  if (!open) return null;

  const openAdminSkills = () => {
    window.open('/admin/extensions?tab=skills', '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-2 sm:p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (hasDirtyFile && !window.confirm('当前附属文件有未保存修改，确定放弃并关闭吗？')) {
          return;
        }
        setOpen(false);
      }}
    >
      <div
        className="flex h-[min(780px,94dvh)] max-h-[94dvh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <h2 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                Skill 技能库（个人上传与全站精选）
              </h2>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                全站公共技能可直接选用；登录用户可新建、编辑与上传私有 .zip 技能包
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!authenticated && allowUserCustomSkills && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openAuthModal('login', '登录后即可上传和管理你的个人私有 Skill 技能包');
                }}
                className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>登录上传个人 Skill</span>
              </button>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={openAdminSkills}
                title="前往管理后台管理全站公共技能与用户技能"
                className="inline-flex h-7.5 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span>后台管理</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}

            <button
              type="button"
              aria-label="关闭技能库管理"
              onClick={() => {
                if (
                  hasDirtyFile &&
                  !window.confirm('当前附属文件有未保存修改，确定放弃并关闭吗？')
                ) {
                  return;
                }
                setOpen(false);
              }}
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 主体：复用无 store 通用 SkillEditorWorkspace */}
        <div className="min-h-0 flex-1 overflow-hidden">
          <SkillEditorWorkspace
            mode="user"
            skills={skills}
            loading={skillsLoading}
            onSkillsChange={setSkills}
            onRefresh={refreshSkills}
            pinnedSlugs={selectedSkillSlugs}
            onTogglePin={toggleSkillSlug}
            allowCreate={canCreatePersonal}
            allowUserSkillScripts={allowUserSkillScripts}
            onOpenAdminManage={isAdmin ? openAdminSkills : undefined}
            hideTitle
            onDirtyChange={setHasDirtyFile}
            className="h-full border-0 rounded-none"
          />
        </div>
      </div>
    </div>
  );
}
