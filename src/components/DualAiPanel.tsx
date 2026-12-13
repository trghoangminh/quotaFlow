import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  CheckCircle2,
  FileDiff,
  FolderGit2,
  Loader2,
  Play,
  RotateCw,
  Square,
} from "lucide-react";
import { OrchestratorPhase, OrchestratorState } from "../types/quota";

interface DualAiPanelProps {
  state: OrchestratorState;
}

const STEPS: { key: OrchestratorPhase; label: string; agent: string }[] = [
  { key: "plan", label: "Plan", agent: "Claude" },
  { key: "code", label: "Code & Fix", agent: "Codex" },
  { key: "review", label: "Review", agent: "Claude" },
];

function stepStatus(
  stepKey: OrchestratorPhase,
  current: OrchestratorPhase
): "done" | "active" | "pending" | "error" {
  const order = ["plan", "code", "review", "done"];
  const curIdx = order.indexOf(current);
  const stepIdx = order.indexOf(stepKey);

  if (current === "error") return stepIdx === 0 ? "error" : "pending";
  if (current === "done" || curIdx > stepIdx) return "done";
  if (curIdx === stepIdx) return "active";
  return "pending";
}

export function DualAiPanel({ state }: DualAiPanelProps) {
  const [workdir, setWorkdir] = useState("C:\\minh.truong\\quotaFlow");
  const [task, setTask] = useState("");
  const [autoFix, setAutoFix] = useState(true);
  const [activeTab, setActiveTab] = useState<"plan" | "code" | "review" | "diff">(
    "plan"
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (
      state.running &&
      (state.phase === "plan" ||
        state.phase === "code" ||
        state.phase === "review")
    ) {
      setActiveTab(state.phase);
    }
  }, [state.running, state.phase]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [state.planOutput, state.codeOutput, state.reviewOutput, activeTab]);

  const handleRun = async () => {
    setLocalError(null);
    setActiveTab("plan");
    try {
      await invoke("run_dual_ai", { workdir, task, autoFix });
    } catch (err) {
      setLocalError(String(err));
    }
  };

  const handleCancel = async () => {
    try {
      await invoke("cancel_dual_ai");
    } catch (err) {
      console.error(err);
    }
  };

  const renderDiff = () => {
    if (!state.diffOutput && state.changedFiles.length === 0) {
      return (
        <span className="text-zinc-600">No git changes captured yet.</span>
      );
    }
    return (
      <div className="space-y-2">
        {state.changedFiles.length > 0 && (
          <div className="flex flex-wrap gap-1 border-b border-white/[0.06] pb-2">
            {state.changedFiles.map((f, i) => (
              <span
                key={i}
                className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-zinc-300"
              >
                {f}
              </span>
            ))}
          </div>
        )}
        <div className="space-y-0.5">
          {state.diffOutput.split("\n").map((line, i) => {
            const cls = line.startsWith("+") && !line.startsWith("+++")
              ? "text-emerald-400"
              : line.startsWith("-") && !line.startsWith("---")
                ? "text-rose-400"
                : line.startsWith("@@")
                  ? "text-indigo-300"
                  : "text-zinc-400";
            return (
              <div key={i} className={`whitespace-pre-wrap break-all ${cls}`}>
                {line || " "}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const displayOutput =
    activeTab === "plan"
      ? state.planOutput
      : activeTab === "code"
        ? state.codeOutput
        : state.reviewOutput;

  return (
    <div className="flex h-full flex-col gap-2.5">
      <div className="space-y-2 rounded-xl bg-[#131722] p-3 ring-1 ring-white/[0.06]">
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
            <FolderGit2 className="h-3.5 w-3.5 text-zinc-500" />
            Workspace
          </label>
          {state.round > 0 && (
            <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
              Round {state.round}/{state.maxRounds}
            </span>
          )}
        </div>

        <input
          type="text"
          value={workdir}
          onChange={(e) => setWorkdir(e.target.value)}
          disabled={state.running}
          placeholder="C:\path\to\project"
          className="w-full rounded-lg bg-[#0B0D12] px-2.5 py-1.5 text-xs text-zinc-200 ring-1 ring-white/[0.08] focus:outline-none focus:ring-indigo-500/50 disabled:opacity-50"
        />

        <textarea
          rows={2}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          disabled={state.running}
          placeholder="Describe feature or bug (Claude plans & reviews, Codex codes & fixes)..."
          className="w-full resize-none rounded-lg bg-[#0B0D12] px-2.5 py-2 text-xs text-zinc-200 placeholder:text-zinc-600 ring-1 ring-white/[0.08] focus:outline-none focus:ring-indigo-500/50 disabled:opacity-50"
        />

        <div className="flex items-center justify-between pt-0.5">
          <button
            type="button"
            disabled={state.running}
            onClick={() => setAutoFix((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[10px] font-medium ring-1 transition ${
              autoFix
                ? "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30"
                : "bg-white/[0.03] text-zinc-400 ring-white/[0.08]"
            } disabled:opacity-50`}
          >
            <RotateCw className="h-2.5 w-2.5" />
            Auto-fix loop {autoFix ? "ON (2x)" : "OFF"}
          </button>

          {state.running ? (
            <button
              onClick={handleCancel}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 ring-1 ring-rose-500/30 hover:bg-rose-500/30"
            >
              <Square className="h-3 w-3 fill-current" />
              Stop
            </button>
          ) : (
            <button
              onClick={handleRun}
              disabled={!task.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
            >
              <Play className="h-3 w-3 fill-current" />
              Run
            </button>
          )}
        </div>
      </div>

      {/* 3-Step Pipeline + Diff Tab */}
      <div className="grid grid-cols-4 gap-1.5">
        {STEPS.map((s) => {
          const st = stepStatus(s.key, state.phase);
          return (
            <button
              key={s.key}
              onClick={() =>
                setActiveTab(s.key as "plan" | "code" | "review")
              }
              className={`flex flex-col items-start rounded-xl p-2 text-left ring-1 transition ${
                activeTab === s.key
                  ? "bg-white/[0.07] ring-white/[0.18]"
                  : "bg-[#131722] ring-white/[0.06] hover:ring-white/[0.12]"
              }`}
            >
              <div className="mb-0.5 flex w-full items-center justify-between">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-zinc-400">
                  {s.agent}
                </span>
                {st === "active" && (
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                )}
                {st === "done" && (
                  <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                )}
                {st === "error" && (
                  <AlertCircle className="h-3 w-3 text-rose-400" />
                )}
              </div>
              <span className="text-[11px] font-medium text-zinc-200">
                {s.label}
              </span>
            </button>
          );
        })}

        <button
          onClick={() => setActiveTab("diff")}
          className={`flex flex-col items-start rounded-xl p-2 text-left ring-1 transition ${
            activeTab === "diff"
              ? "bg-white/[0.07] ring-white/[0.18]"
              : "bg-[#131722] ring-white/[0.06] hover:ring-white/[0.12]"
          }`}
        >
          <div className="mb-0.5 flex w-full items-center justify-between">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-zinc-400">
              Git
            </span>
            <FileDiff className="h-3 w-3 text-zinc-400" />
          </div>
          <span className="text-[11px] font-medium text-zinc-200">
            Diff{state.changedFiles.length > 0 ? ` (${state.changedFiles.length})` : ""}
          </span>
        </button>
      </div>

      {(localError || state.error) && (
        <div className="rounded-lg bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-300 ring-1 ring-rose-500/20">
          {localError || state.error}
        </div>
      )}

      {/* Streaming Output / Diff Viewer */}
      <div className="flex-1 overflow-y-auto rounded-xl bg-[#080A0F] p-3 font-mono text-[11px] leading-relaxed text-zinc-300 ring-1 ring-white/[0.06] select-text">
        {activeTab === "diff" ? (
          renderDiff()
        ) : displayOutput ? (
          <pre className="whitespace-pre-wrap break-words">{displayOutput}</pre>
        ) : (
          <span className="text-zinc-600">
            {state.running
              ? `Streaming ${state.phase} phase...`
              : `No ${activeTab} output yet.`}
          </span>
        )}
        <div ref={logEndRef} />
      </div>
    </div>
  );
}
