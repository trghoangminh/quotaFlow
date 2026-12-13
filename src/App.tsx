import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ArrowDownCircle, Minus, Pin, PinOff, RefreshCw } from "lucide-react";
import { OrchestratorState, QuotaSnapshot } from "./types/quota";
import { ProviderCard } from "./components/ProviderCard";
import { DualAiPanel } from "./components/DualAiPanel";

function formatUpdatedAt(unixSec: number | null): string {
  if (!unixSec) return "Never";
  return new Date(unixSec * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function LoadingSkeleton() {
  return (
    <div className="space-y-3">
      {[0, 1].map((i) => (
        <div
          key={i}
          className="animate-pulse rounded-xl bg-[#131722] p-4 ring-1 ring-white/[0.06]"
        >
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-7 w-7 rounded-lg bg-white/[0.06]" />
              <div className="h-4 w-16 rounded bg-white/[0.06]" />
            </div>
            <div className="h-3 w-12 rounded bg-white/[0.06]" />
          </div>
          <div className="space-y-3">
            <div className="h-6 rounded bg-white/[0.04]" />
            <div className="h-6 rounded bg-white/[0.04]" />
          </div>
        </div>
      ))}
    </div>
  );
}

const INITIAL_ORCH: OrchestratorState = {
  running: false,
  phase: "idle",
  round: 0,
  maxRounds: 2,
  planOutput: "",
  codeOutput: "",
  reviewOutput: "",
  diffOutput: "",
  changedFiles: [],
  error: null,
};

export function App() {
  const [tab, setTab] = useState<"quotas" | "dualai">("quotas");
  const [snapshots, setSnapshots] = useState<QuotaSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [orchState, setOrchState] = useState<OrchestratorState>(INITIAL_ORCH);
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<string>("");

  const fetchQuotas = useCallback(async (forceApi: boolean) => {
    setRefreshing(true);
    try {
      const data = await invoke<QuotaSnapshot[]>("get_quotas", { forceApi });
      setSnapshots(data);
    } catch (err) {
      console.error("Failed to fetch quotas:", err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const checkForUpdate = useCallback(async () => {
    try {
      const update = await check();
      if (update?.available) {
        setPendingUpdate(update);
      }
    } catch {
      // Ignore network/no-release errors silently
    }
  }, []);

  const installUpdate = async () => {
    if (!pendingUpdate || updating) return;
    setUpdating(true);
    setUpdateProgress("Downloading...");
    try {
      let downloaded = 0;
      let total = 0;
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) {
            const pct = Math.min(100, Math.round((downloaded / total) * 100));
            setUpdateProgress(`${pct}%`);
          }
        } else if (event.event === "Finished") {
          setUpdateProgress("Restarting...");
        }
      });
      await relaunch();
    } catch (err) {
      console.error("Update failed:", err);
      setUpdating(false);
      setUpdateProgress("");
    }
  };

  const togglePin = async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await invoke("set_pinned", { pinned: next });
    } catch (err) {
      console.error("Failed to toggle pin:", err);
    }
  };

  useEffect(() => {
    fetchQuotas(false);
    checkForUpdate();

    const unlistenQuota = listen<QuotaSnapshot[]>("quota-updated", (event) => {
      setSnapshots(event.payload);
      setLoading(false);
    });

    const unlistenOrch = listen<OrchestratorState>(
      "orchestrator-update",
      (event) => {
        setOrchState(event.payload);
      }
    );

    return () => {
      unlistenQuota.then((u) => u());
      unlistenOrch.then((u) => u());
    };
  }, [fetchQuotas, checkForUpdate]);

  const lastUpdated =
    snapshots.length > 0
      ? Math.max(...snapshots.map((s) => s.updatedAt))
      : null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl bg-[#0B0D12] text-zinc-100 ring-1 ring-white/[0.1] shadow-2xl">
      <header
        data-tauri-drag-region
        className="flex cursor-grab items-center justify-between border-b border-white/[0.06] px-4 py-2.5 active:cursor-grabbing"
      >
        <div data-tauri-drag-region className="flex items-center gap-3">
          <div data-tauri-drag-region className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-indigo-400 shadow-[0_0_8px_rgba(129,140,248,0.8)]" />
            <h1
              data-tauri-drag-region
              className="text-[13px] font-semibold tracking-tight text-zinc-100"
            >
              QuotaFlow
            </h1>
          </div>

          <div className="flex rounded-lg bg-white/[0.04] p-0.5 ring-1 ring-white/[0.06]">
            <button
              onClick={() => setTab("quotas")}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                tab === "quotas"
                  ? "bg-white/[0.1] text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Quotas
            </button>
            <button
              onClick={() => setTab("dualai")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                tab === "dualai"
                  ? "bg-white/[0.1] text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Dual-AI
              {orchState.running && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={togglePin}
            title={pinned ? "Unpin (auto-hide on blur)" : "Pin window on top"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
              pinned
                ? "bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30"
                : "text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
            }`}
          >
            {pinned ? (
              <Pin className="h-3.5 w-3.5" />
            ) : (
              <PinOff className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            onClick={() => fetchQuotas(true)}
            disabled={refreshing}
            title="Sync quotas now"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-indigo-400" : ""}`}
            />
          </button>

          <button
            onClick={() => getCurrentWindow().hide()}
            title="Minimize to tray"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {pendingUpdate && (
        <div className="flex items-center justify-between border-b border-indigo-500/20 bg-indigo-500/10 px-4 py-1.5 text-[11px]">
          <span className="font-medium text-indigo-200">
            Update v{pendingUpdate.version} ready
          </span>
          <button
            onClick={installUpdate}
            disabled={updating}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-500 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-60"
          >
            <ArrowDownCircle className="h-3 w-3" />
            {updating ? updateProgress : "Install & Restart"}
          </button>
        </div>
      )}

      <main className="flex-1 overflow-y-auto p-3.5">
        {tab === "quotas" ? (
          <div className="space-y-3">
            {loading ? (
              <LoadingSkeleton />
            ) : (
              snapshots.map((snap, idx) => (
                <ProviderCard key={snap.provider} snapshot={snap} index={idx} />
              ))
            )}
          </div>
        ) : (
          <DualAiPanel state={orchState} />
        )}
      </main>

      <footer className="flex items-center justify-between border-t border-white/[0.06] px-4 py-2 text-[11px] text-zinc-500">
        <span className="tabular-nums">
          Last synced {formatUpdatedAt(lastUpdated)}
        </span>
        <button
          onClick={checkForUpdate}
          className="text-zinc-500 transition hover:text-zinc-300"
          title="Check for updates"
        >
          v0.1.0 · {pinned ? "Pinned" : "Auto-hide"}
        </button>
      </footer>
    </div>
  );
}

export default App;
