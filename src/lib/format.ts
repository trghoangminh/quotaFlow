import { RunOutcome } from "../types/quota";

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}g ${m.toString().padStart(2, "0")}p`;
  if (m > 0) return `${m}p ${sec.toString().padStart(2, "0")}s`;
  return `${sec}s`;
}

export function formatDateTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
  });
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return `${n}`;
}

/** Token "mới" của Claude (input + cache tạo mới + output); cache đọc lại rẻ hơn nhiều nên tách riêng. */
export function claudeFresh(u: { input: number; output: number } | null | undefined): number {
  return u ? u.input + u.output : 0;
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}

export function projectName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export const OUTCOME_META: Record<
  RunOutcome,
  { label: string; tone: string; dot: string }
> = {
  idle: { label: "Sẵn sàng", tone: "text-zinc-400 bg-white/[0.04] ring-white/10", dot: "bg-zinc-500" },
  running: { label: "Đang chạy", tone: "text-indigo-200 bg-indigo-500/10 ring-indigo-400/30", dot: "bg-indigo-400 animate-pulse" },
  pushed: { label: "Đã push", tone: "text-emerald-200 bg-emerald-500/10 ring-emerald-400/30", dot: "bg-emerald-400" },
  committed: { label: "Đã commit", tone: "text-emerald-200 bg-emerald-500/10 ring-emerald-400/30", dot: "bg-emerald-400" },
  approved: { label: "Đã duyệt", tone: "text-emerald-200 bg-emerald-500/10 ring-emerald-400/30", dot: "bg-emerald-400" },
  needs_attention: { label: "Cần bạn xem", tone: "text-amber-200 bg-amber-500/10 ring-amber-400/30", dot: "bg-amber-400" },
  error: { label: "Lỗi", tone: "text-rose-200 bg-rose-500/10 ring-rose-400/30", dot: "bg-rose-400" },
  cancelled: { label: "Đã huỷ", tone: "text-zinc-300 bg-white/[0.05] ring-white/10", dot: "bg-zinc-400" },
};
