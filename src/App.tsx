import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ArrowDownCircle, Gauge, History, Settings2, Workflow } from "lucide-react";
import { OrchestratorState, QuotaSnapshot } from "./types/quota";
import { Logo } from "./components/Logo";
import { useSettings } from "./lib/settings";
import { PipelineView } from "./views/PipelineView";
import { QuotasView } from "./views/QuotasView";
import { HistoryView } from "./views/HistoryView";
import { SettingsView } from "./views/SettingsView";
import { OUTCOME_META } from "./lib/format";

export type View = "pipeline" | "quotas" | "history" | "settings";

export const IDLE_STATE: OrchestratorState = {
  id: "",
  running: false,
  phase: "idle",
  outcome: "idle",
  task: "",
  workdir: "",
  branch: "",
  baseSha: "",
  pushBranch: "main",
  verifyCmd: "",
  usePlan: false,
  planner: "claude",
  coder: "codex",
  reviewer: "claude",
  protectedPaths: [],
  projectConfig: false,
  planItemId: null,
  planItemTitle: null,
  maxRounds: 8,
  round: 0,
  planOutput: "",
  planTokens: null,
  rounds: [],
  diffOutput: "",
  changedFiles: [],
  commitSha: null,
  commitMessage: null,
  pushOutput: "",
  error: null,
  startedAt: 0,
  finishedAt: null,
};

const NAV: { key: View; label: string; icon: typeof Workflow }[] = [
  { key: "pipeline", label: "Pipeline", icon: Workflow },
  { key: "quotas", label: "Quota", icon: Gauge },
  { key: "history", label: "Lịch sử", icon: History },
  { key: "settings", label: "Cài đặt", icon: Settings2 },
];

function MiniQuota({ snap }: { snap: QuotaSnapshot }) {
  const name = snap.provider === "claude" ? "Claude" : "Codex";
  const used = snap.session5h ? Math.round(snap.session5h.usedPercent) : null;
  const stale = snap.source === "cache";
  const tone =
    used === null ? "bg-zinc-600" : used >= 85 ? "bg-rose-400" : used >= 60 ? "bg-amber-400" : "bg-emerald-400";
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-zinc-400" title={stale ? "Lần cập nhật gần nhất lỗi — đang hiện số liệu cũ" : undefined}>
          {name} · 5g{stale && <span className="text-zinc-600"> · cũ</span>}
        </span>
        <span className="tabular-nums text-zinc-300">{used === null ? "—" : `${100 - used}% còn`}</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-white/[0.07]">
        <div className={`h-full rounded-full ${tone} transition-all duration-700`} style={{ width: `${used ?? 0}%` }} />
      </div>
    </div>
  );
}

export function App() {
  const [view, setView] = useState<View>("pipeline");
  const [snapshots, setSnapshots] = useState<QuotaSnapshot[]>([]);
  const [loadingQuotas, setLoadingQuotas] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [live, setLive] = useState<OrchestratorState>(IDLE_STATE);
  const [viewing, setViewing] = useState<OrchestratorState | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [updateLabel, setUpdateLabel] = useState("");
  const { settings, update, rememberWorkdir } = useSettings();

  const fetchQuotas = useCallback(async (forceApi: boolean) => {
    setRefreshing(true);
    try {
      setSnapshots(await invoke<QuotaSnapshot[]>("get_quotas", { forceApi }));
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingQuotas(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchQuotas(false);
    invoke<OrchestratorState>("get_current_run").then((s) => s.id && setLive(s)).catch(() => {});
    check()
      .then((u) => u?.available && setPendingUpdate(u))
      .catch(() => {});

    const a = listen<QuotaSnapshot[]>("quota-updated", (e) => {
      setSnapshots(e.payload);
      setLoadingQuotas(false);
    });
    const b = listen<OrchestratorState>("orchestrator-update", (e) => setLive(e.payload));
    return () => {
      a.then((u) => u());
      b.then((u) => u());
    };
  }, [fetchQuotas]);

  const installUpdate = async () => {
    if (!pendingUpdate) return;
    setUpdateLabel("Đang tải…");
    try {
      await pendingUpdate.downloadAndInstall((ev) => {
        if (ev.event === "Finished") setUpdateLabel("Khởi động lại…");
      });
      await relaunch();
    } catch (err) {
      console.error(err);
      setUpdateLabel("");
    }
  };

  const openRun = (run: OrchestratorState) => {
    setViewing(run);
    setView("pipeline");
  };

  const liveMeta = OUTCOME_META[live.running ? "running" : live.outcome] ?? OUTCOME_META.idle;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0A0B10] text-zinc-100">
      {/* Sidebar */}
      <aside className="flex w-[228px] shrink-0 flex-col border-r border-white/[0.06] bg-[#0D0F15]">
        <div data-tauri-drag-region className="h-11 shrink-0" />
        <div data-tauri-drag-region className="flex items-center gap-2.5 px-4 pb-5">
          <Logo size={30} />
          <div data-tauri-drag-region>
            <div className="text-[14px] font-semibold tracking-tight">QuotaFlow</div>
            <div className="text-[11px] text-zinc-500">Claude × Codex</div>
          </div>
        </div>

        <nav className="space-y-0.5 px-2.5">
          {NAV.map(({ key, label, icon: Icon }) => {
            const active = view === key;
            return (
              <button
                key={key}
                onClick={() => {
                  setView(key);
                  if (key === "pipeline") setViewing(null);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition ${
                  active ? "bg-white/[0.08] text-white" : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="flex-1 text-left">{label}</span>
                {key === "pipeline" && live.running && (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3 border-t border-white/[0.06] p-4">
          {live.id && (
            <button
              onClick={() => {
                setViewing(null);
                setView("pipeline");
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ring-1 ${liveMeta.tone}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${liveMeta.dot}`} />
              <span className="truncate">
                {liveMeta.label}
                {live.running && live.round > 0 ? ` · vòng ${live.round}` : ""}
              </span>
            </button>
          )}
          {snapshots.map((s) => (
            <MiniQuota key={s.provider} snap={s} />
          ))}
          {pendingUpdate ? (
            <button
              onClick={installUpdate}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-500 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-400"
            >
              <ArrowDownCircle className="h-3.5 w-3.5" />
              {updateLabel || `Cập nhật v${pendingUpdate.version}`}
            </button>
          ) : (
            <div className="text-[10px] text-zinc-600">v0.2.0</div>
          )}
        </div>
      </aside>

      {/* Main */}
      <main className="flex min-w-0 flex-1 flex-col">
        {view === "pipeline" && (
          <PipelineView
            live={live}
            viewing={viewing}
            onExitViewing={() => setViewing(null)}
            settings={settings}
            rememberWorkdir={rememberWorkdir}
            onOpenSettings={() => setView("settings")}
          />
        )}
        {view === "quotas" && (
          <QuotasView
            snapshots={snapshots}
            loading={loadingQuotas}
            refreshing={refreshing}
            onRefresh={() => fetchQuotas(true)}
          />
        )}
        {view === "history" && <HistoryView onOpen={openRun} liveId={live.running ? live.id : ""} />}
        {view === "settings" && <SettingsView settings={settings} update={update} />}
      </main>
    </div>
  );
}

export default App;
