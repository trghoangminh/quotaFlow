import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, GitCommitHorizontal, Trash2 } from "lucide-react";
import { OrchestratorState, RunSummary } from "../types/quota";
import { formatDateTime, formatDuration, OUTCOME_META, projectName, shortSha } from "../lib/format";
import { PageHeader } from "../components/PageHeader";

export function HistoryView({ onOpen, liveId }: { onOpen: (s: OrchestratorState) => void; liveId: string }) {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);

  const load = () => invoke<RunSummary[]>("list_runs").then(setRuns).catch(() => setRuns([]));
  useEffect(() => {
    load();
  }, [liveId]);

  const openRun = async (id: string) => {
    try {
      onOpen(await invoke<OrchestratorState>("get_run", { id }));
    } catch (e) {
      console.error(e);
    }
  };

  const remove = async (id: string) => {
    await invoke("delete_run", { id }).catch(console.error);
    load();
  };

  return (
    <>
      <PageHeader title="Lịch sử" subtitle={runs ? `${runs.length} phiên đã lưu` : "Đang tải…"} />
      <div className="flex-1 overflow-y-auto p-6">
        {runs && runs.length === 0 && <div className="text-[13px] text-zinc-500">Chưa có phiên nào.</div>}
        <div className="max-w-5xl overflow-hidden rounded-xl ring-1 ring-white/[0.06]">
          {runs?.map((r, i) => {
            const meta = OUTCOME_META[r.outcome] ?? OUTCOME_META.idle;
            return (
              <div
                key={r.id}
                className={`group flex cursor-pointer items-center gap-4 bg-[#0E1016] px-4 py-3 hover:bg-white/[0.03] ${
                  i > 0 ? "border-t border-white/[0.05]" : ""
                }`}
                onClick={() => openRun(r.id)}
              >
                <span className={`inline-flex w-[112px] shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${meta.tone}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-zinc-100">{r.task}</div>
                  <div className="mt-0.5 flex items-center gap-3 text-[11px] text-zinc-500">
                    <span>{projectName(r.workdir)}</span>
                    <span>{formatDateTime(r.startedAt)}</span>
                    <span>{r.rounds} vòng</span>
                    {r.finishedAt && <span>{formatDuration(r.finishedAt - r.startedAt)}</span>}
                    {r.commitSha && (
                      <span className="inline-flex items-center gap-1 font-mono">
                        <GitCommitHorizontal className="h-3 w-3" />
                        {shortSha(r.commitSha)}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(r.id);
                  }}
                  title="Xoá khỏi lịch sử"
                  className="rounded-md p-1.5 text-zinc-600 opacity-0 hover:bg-white/[0.06] hover:text-rose-300 group-hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <ChevronRight className="h-4 w-4 text-zinc-600" />
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
