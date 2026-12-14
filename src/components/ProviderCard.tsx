import { AlertCircle, Terminal } from "lucide-react";
import { QuotaSnapshot, WindowUsage } from "../types/quota";
import { ProgressBar } from "./ProgressBar";
import { Countdown } from "./Countdown";

interface ProviderCardProps {
  snapshot: QuotaSnapshot;
  index: number;
}

function ClaudeMark() {
  return (
    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-500/15 text-orange-400">
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current">
        <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
      </svg>
    </div>
  );
}

function CodexMark() {
  return (
    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3.5 w-3.5"
      >
        <polyline points="5 17 11 11 5 5" />
        <line x1="13" y1="18" x2="19" y2="18" />
      </svg>
    </div>
  );
}

function WindowSection({
  title,
  window,
  primary = false,
}: {
  title: string;
  window: WindowUsage | null;
  primary?: boolean;
}) {
  if (!window) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-zinc-500">
          <span>{title}</span>
          <span>Chưa có dữ liệu</span>
        </div>
        <ProgressBar usedPercent={0} height={primary ? "md" : "sm"} />
      </div>
    );
  }

  const used = Math.max(0, Math.min(100, window.usedPercent));
  const left = Math.max(0, 100 - used);

  const leftColor =
    used >= 85
      ? "text-rose-400"
      : used >= 60
        ? "text-amber-300"
        : "text-zinc-100";

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <div className="flex items-center gap-2">
          <span
            className={
              primary
                ? "text-xs font-medium text-zinc-200"
                : "text-[11px] font-medium text-zinc-400"
            }
          >
            {title}
          </span>
          <Countdown resetsAt={window.resetsAt} />
        </div>

        <div className="flex items-baseline gap-1.5 tabular-nums">
          <span
            className={`${primary ? "text-sm font-semibold" : "text-xs font-semibold"} ${leftColor}`}
          >
            {left.toFixed(0)}% còn
          </span>
          <span className="text-[10px] text-zinc-500">
            ({used.toFixed(0)}% đã dùng)
          </span>
        </div>
      </div>

      <ProgressBar usedPercent={used} height={primary ? "md" : "sm"} />
    </div>
  );
}

export function ProviderCard({ snapshot, index }: ProviderCardProps) {
  const isClaude = snapshot.provider === "claude";
  const title = isClaude ? "Claude" : "Codex";

  const renderStatus = () => {
    switch (snapshot.status.kind) {
      case "ok":
        return (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {snapshot.source === "local_log" ? "Cục bộ" : "Trực tiếp"}
          </span>
        );
      case "notLoggedIn":
        return (
          <span className="text-[11px] font-medium text-zinc-500">
            Chưa kết nối
          </span>
        );
      case "tokenExpired":
        return (
          <span className="text-[11px] font-medium text-amber-400">
            Phiên hết hạn
          </span>
        );
      case "rateLimited":
        return (
          <span className="text-[11px] font-medium text-amber-400">
            Bị giới hạn
          </span>
        );
      case "error":
        return (
          <span
            className="inline-flex max-w-[140px] items-center gap-1 truncate text-[11px] text-rose-400"
            title={snapshot.status.message}
          >
            <AlertCircle className="h-3 w-3 shrink-0" />
            {snapshot.status.message}
          </span>
        );
    }
  };

  const isUnavailable =
    snapshot.status.kind === "notLoggedIn" ||
    snapshot.status.kind === "tokenExpired";

  return (
    <section
      style={{ animationDelay: `${index * 70}ms` }}
      className="animate-card-in rounded-xl bg-[#12141C] p-4 ring-1 ring-white/[0.06] transition-colors hover:ring-white/[0.12]"
    >
      <div className="mb-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          {isClaude ? <ClaudeMark /> : <CodexMark />}
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-zinc-100">
              {title}
            </h2>
            {snapshot.planType && (
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                {snapshot.planType}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {snapshot.source === "cache" && (
            <span className="text-[10px] text-zinc-500" title="Lần cập nhật gần nhất lỗi — đang hiện số liệu tốt gần nhất">
              số liệu cũ
            </span>
          )}
          {renderStatus()}
        </div>
      </div>

      {isUnavailable && !snapshot.session5h && !snapshot.weekly7d ? (
        <div className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2.5 text-[11px] text-zinc-400">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span>
            {isClaude
              ? "Chạy `claude` rồi `/login` trong terminal để đồng bộ."
              : "Chạy `codex login` trong terminal để đăng nhập."}
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          <WindowSection
            title="Cửa sổ 5 giờ"
            window={snapshot.session5h}
            primary
          />
          <div className="h-px bg-white/[0.05]" />
          <WindowSection title="Tuần (7 ngày)" window={snapshot.weekly7d} />
        </div>
      )}
    </section>
  );
}
