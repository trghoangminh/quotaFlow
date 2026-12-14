import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, ListChecks, Loader2, Play, Repeat } from "lucide-react";
import { PlanItem, RunSummary } from "../types/quota";
import { shortSha } from "../lib/format";

export type ItemStatus = "pending" | "running" | "done" | "attention";

const MANUAL_KEY = "quotaflow.manualDone.v1";

/** Task người dùng tự đánh dấu xong (vd: đã sửa tay và push ngoài app). Khoá: workdir::id */
export function manualDoneSet(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(MANUAL_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

export function setManualDone(workdir: string, id: string, done: boolean) {
  const s = manualDoneSet();
  const k = `${workdir}::${id}`;
  if (done) s.add(k);
  else s.delete(k);
  localStorage.setItem(MANUAL_KEY, JSON.stringify([...s]));
}

export function planItemStatus(item: PlanItem, runs: RunSummary[], workdir: string, liveItemId: string | null): {
  status: ItemStatus;
  sha?: string | null;
  manual?: boolean;
} {
  if (liveItemId === item.id) return { status: "running" };
  if (manualDoneSet().has(`${workdir}::${item.id}`)) return { status: "done", manual: true };
  const mine = runs.filter((r) => r.planItemId === item.id && r.workdir === workdir);
  const done = mine.find((r) => r.outcome === "pushed" || r.outcome === "committed" || r.outcome === "approved");
  if (done) return { status: "done", sha: done.commitSha };
  const latest = mine[0];
  if (latest && (latest.outcome === "needs_attention" || latest.outcome === "error")) return { status: "attention" };
  return { status: "pending" };
}

function Icon({ s }: { s: ItemStatus }) {
  if (s === "running") return <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />;
  if (s === "done") return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
  if (s === "attention") return <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />;
  return <CircleDashed className="h-3.5 w-3.5 text-zinc-600" />;
}

interface Props {
  items: PlanItem[];
  runs: RunSummary[];
  workdir: string;
  liveItemId: string | null;
  busy: boolean;
  autoContinue: boolean;
  onToggleAuto: (v: boolean) => void;
  onRun: (id: string) => void;
}

export function PlanPanel({ items, runs, workdir, liveItemId, busy, autoContinue, onToggleAuto, onRun }: Props) {
  const [open, setOpen] = useState(true);
  const [, setTick] = useState(0);
  const toggleManual = (id: string, done: boolean) => {
    setManualDone(workdir, id, done);
    setTick((t) => t + 1);
  };
  const statuses = items.map((it) => ({ it, ...planItemStatus(it, runs, workdir, liveItemId) }));
  const doneCount = statuses.filter((x) => x.status === "done").length;
  const next = statuses.find((x) => x.status === "pending" || x.status === "attention");

  return (
    <div className="mb-4 rounded-lg bg-white/[0.025] ring-1 ring-white/[0.06]">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        {open ? <ChevronDown className="h-3.5 w-3.5 text-zinc-500" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />}
        <ListChecks className="h-4 w-4 text-indigo-300" />
        <span className="flex-1 text-[12.5px] font-semibold">Kế hoạch của repo</span>
        <span className="tabular-nums text-[11px] text-zinc-400">
          {doneCount}/{items.length}
        </span>
      </button>
      <div className="mx-3 mb-2 h-1 overflow-hidden rounded-full bg-white/[0.06]">
        <div className="h-full rounded-full bg-emerald-400/80 transition-all" style={{ width: `${items.length ? (doneCount / items.length) * 100 : 0}%` }} />
      </div>

      {open && (
        <>
          <ul className="max-h-[260px] space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
            {statuses.map(({ it, status, sha, manual }) => (
              <li
                key={it.id}
                className={`group flex items-start gap-2 rounded-md px-2 py-1.5 ${status === "running" ? "bg-indigo-500/10" : "hover:bg-white/[0.035]"}`}
                title={it.task}
              >
                <span className="mt-0.5">
                  <Icon s={status} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className={`text-[12px] leading-snug ${status === "done" ? "text-zinc-500" : "text-zinc-200"}`}>
                    <span className="mr-1.5 font-mono text-[10.5px] text-zinc-500">{it.id}</span>
                    {it.title}
                  </div>
                  {status === "done" && sha && <div className="font-mono text-[10.5px] text-zinc-600">{shortSha(sha)}</div>}
                  {manual && (
                    <button onClick={() => toggleManual(it.id, false)} className="text-[10.5px] text-zinc-600 hover:text-zinc-300">
                      đánh dấu tay · bỏ đánh dấu
                    </button>
                  )}
                  {status === "attention" && <div className="text-[10.5px] text-amber-300/80">Lần chạy trước cần bạn xem</div>}
                  {it.usePlan && status !== "done" && <div className="text-[10.5px] text-zinc-600">có bước lập kế hoạch</div>}
                </div>
                {status === "attention" && (
                  <button
                    onClick={() => toggleManual(it.id, true)}
                    title="Đã xử lý ngoài app (vd: sửa tay rồi push) — đánh dấu xong"
                    className="rounded p-1 text-zinc-500 opacity-0 hover:bg-white/[0.08] hover:text-emerald-300 group-hover:opacity-100"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                  </button>
                )}
                {status !== "done" && status !== "running" && (
                  <button
                    disabled={busy}
                    onClick={() => onRun(it.id)}
                    title="Chạy task này"
                    className="rounded p-1 text-zinc-500 opacity-0 hover:bg-white/[0.08] hover:text-white disabled:hidden group-hover:opacity-100"
                  >
                    <Play className="h-3 w-3 fill-current" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2 border-t border-white/[0.05] px-3 py-2">
            <button
              disabled={busy || !next}
              onClick={() => next && onRun(next.it.id)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-indigo-500/90 py-1.5 text-[12px] font-semibold text-white hover:bg-indigo-400 disabled:opacity-40"
            >
              <Play className="h-3 w-3 fill-current" />
              {next ? `Chạy ${next.it.id}` : "Đã xong hết"}
            </button>
            <button
              onClick={() => onToggleAuto(!autoContinue)}
              title="Push xong task này thì tự chạy task tiếp theo; dừng khi có task cần bạn xem"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium ring-1 ${
                autoContinue ? "bg-emerald-500/15 text-emerald-200 ring-emerald-400/30" : "text-zinc-400 ring-white/10 hover:text-zinc-200"
              }`}
            >
              <Repeat className="h-3 w-3" /> Tự chạy tiếp
            </button>
          </div>
        </>
      )}
    </div>
  );
}
