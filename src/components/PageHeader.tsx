import { ReactNode } from "react";

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header
      data-tauri-drag-region
      className="flex h-[60px] shrink-0 items-center justify-between gap-4 border-b border-white/[0.06] px-6 pt-1"
    >
      <div data-tauri-drag-region className="min-w-0">
        <h1 data-tauri-drag-region className="truncate text-[15px] font-semibold tracking-tight">
          {title}
        </h1>
        {subtitle && (
          <div data-tauri-drag-region className="truncate text-[12px] text-zinc-500">
            {subtitle}
          </div>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
