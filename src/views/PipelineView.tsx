import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  FileCode2,
  FileDiff,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Play,
  Radio,
  RotateCw,
  ScrollText,
  ShieldCheck,
  Square,
  Terminal,
  Workflow,
  XCircle,
} from "lucide-react";
import { OrchestratorState, ProjectConfig, RoundState, RunSummary } from "../types/quota";
import { AGENT_LABEL, effectiveOptions, Settings, toRunOptions } from "../lib/settings";
import { PlanPanel, planItemStatus } from "../components/PlanPanel";
import { claudeFresh, fmtTokens, formatDuration, OUTCOME_META, projectName, shortSha } from "../lib/format";
import { TokenUsage } from "../types/quota";

/** Lượt chạy cũ (trước khi có đổi vai) không có trường vai: mặc định Codex code, Claude plan/review. */
function rolesOf(s: OrchestratorState) {
  return { planner: s.planner || "claude", coder: s.coder || "codex", reviewer: s.reviewer || "claude" } as const;
}

function claudeTok(u: TokenUsage | null | undefined): string | undefined {
  if (!u) return undefined;
  return `${fmtTokens(claudeFresh(u))} tok${u.cacheRead ? ` (+${fmtTokens(u.cacheRead)} cache)` : ""}`;
}
import { PageHeader } from "../components/PageHeader";

type Agent = "claude" | "codex" | "shell" | "git";
type StepStatus = "pending" | "active" | "done" | "warn" | "error" | "skipped";

interface Step {
  key: string;
  title: string;
  agent: Agent;
  status: StepStatus;
  badge?: string;
  round?: number;
  tokens?: string;
}

const AGENT_META: Record<Agent, { label: string; cls: string }> = {
  claude: { label: "Claude", cls: "text-orange-300 bg-orange-500/10 ring-orange-400/20" },
  codex: { label: "Codex", cls: "text-sky-300 bg-sky-500/10 ring-sky-400/20" },
  shell: { label: "Shell", cls: "text-zinc-300 bg-white/[0.05] ring-white/10" },
  git: { label: "Git", cls: "text-emerald-300 bg-emerald-500/10 ring-emerald-400/20" },
};

function roundSteps(s: OrchestratorState, r: RoundState, isLast: boolean): Step[] {
  const failedHere = isLast && !s.running && (s.outcome === "error" || s.outcome === "cancelled");
  const live = isLast && s.running;
  const steps: Step[] = [];
  const roles = rolesOf(s);
  const to = `gửi ${AGENT_LABEL[roles.coder]}`;

  // Code
  let code: Step = { key: `r${r.index}-code`, title: "Viết code", agent: roles.coder, status: "done", round: r.index };
  if (r.status === "code") code.status = live ? "active" : failedHere ? "error" : "pending";
  if (r.status === "no_changes") code = { ...code, status: "warn", badge: "Không có thay đổi" };
  else if (r.status === "protected") code = { ...code, status: "error", badge: "Sửa file được bảo vệ → chờ duyệt" };
  else if (r.diffStat) code.badge = r.diffStat.replace(/ files? changed/, " file").replace(/insertions?\(\+\)/, "+").replace(/deletions?\(-\)/, "−");
  if (r.resumed && r.index > 1) code.badge = `nối tiếp phiên${code.badge ? ` · ${code.badge}` : ""}`;
  if (r.codeTokens) code.tokens = `${fmtTokens(r.codeTokens)} tok`;
  steps.push(code);

  // Verify
  if (s.verifyCmd) {
    const v: Step = { key: `r${r.index}-verify`, title: "Kiểm tra", agent: "shell", status: "pending", round: r.index };
    if (r.status === "verify") v.status = live ? "active" : failedHere ? "error" : "pending";
    else if (r.status === "verify_failed") Object.assign(v, { status: "error", badge: `Thất bại → ${to}` });
    else if (["review", "lgtm", "changes", "hook_failed"].includes(r.status)) Object.assign(v, { status: "done", badge: "Pass" });
    else if (r.status === "no_changes" || r.status === "protected") v.status = "skipped";
    steps.push(v);
  }

  // Review
  const rv: Step = { key: `r${r.index}-review`, title: "Review", agent: roles.reviewer, status: "pending", round: r.index };
  if (r.status === "review") rv.status = live ? "active" : failedHere ? "error" : "pending";
  else if (r.status === "lgtm") Object.assign(rv, { status: "done", badge: "LGTM" });
  else if (r.status === "changes") Object.assign(rv, { status: "warn", badge: `Cần sửa → ${to}` });
  else if (r.status === "hook_failed") Object.assign(rv, { status: "warn", badge: `LGTM nhưng hook commit chặn → ${to}` });
  else if (r.status === "verify_failed" || r.status === "no_changes" || r.status === "protected") rv.status = "skipped";
  rv.tokens = roles.reviewer === "claude" ? claudeTok(r.reviewTokens) : r.reviewTokens?.input ? `${fmtTokens(r.reviewTokens.input)} tok` : undefined;
  steps.push(rv);
  return steps;
}

function buildSteps(s: OrchestratorState): Step[] {
  if (!s.id) return [];
  const steps: Step[] = [];
  if (s.usePlan) {
    const planner = rolesOf(s).planner;
    const plan: Step = {
      key: "plan",
      title: "Lập kế hoạch",
      agent: planner,
      status: "done",
      tokens: planner === "claude" ? claudeTok(s.planTokens) : s.planTokens?.input ? `${fmtTokens(s.planTokens.input)} tok` : undefined,
    };
    if (s.phase === "preflight" || s.phase === "plan") plan.status = s.running ? "active" : "pending";
    if (!s.running && s.rounds.length === 0 && (s.outcome === "error" || s.outcome === "cancelled")) plan.status = "error";
    steps.push(plan);
  }

  s.rounds.forEach((r, i) => steps.push(...roundSteps(s, r, i === s.rounds.length - 1)));

  const approved = s.rounds.some((r) => r.status === "lgtm");
  if (approved) {
    const ship: Step = { key: "ship", title: s.pushBranch && s.outcome !== "approved" ? "Commit & Push" : "Hoàn tất", agent: "git", status: "done" };
    if (s.phase === "commit" || s.phase === "push") ship.status = s.running ? "active" : "error";
    else if (s.outcome === "pushed") ship.badge = `→ ${s.pushBranch} · ${shortSha(s.commitSha)}`;
    else if (s.outcome === "committed") Object.assign(ship, { status: s.error ? "warn" : "done", badge: `Commit ${shortSha(s.commitSha)}${s.error ? " · push lỗi" : ""}` });
    else if (s.outcome === "approved") ship.badge = "Không tự commit";
    else if (s.outcome === "needs_attention") Object.assign(ship, { status: "error", badge: "Commit lỗi" });
    else if (s.outcome === "error" || s.outcome === "cancelled") ship.status = "error";
    steps.push(ship);
  }
  return steps;
}

function StatusIcon({ status }: { status: StepStatus }) {
  switch (status) {
    case "active":
      return <Loader2 className="h-4 w-4 animate-spin text-indigo-300" />;
    case "done":
      return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
    case "warn":
      return <AlertTriangle className="h-4 w-4 text-amber-400" />;
    case "error":
      return <XCircle className="h-4 w-4 text-rose-400" />;
    case "skipped":
      return <CircleDashed className="h-4 w-4 text-zinc-700" />;
    default:
      return <CircleDashed className="h-4 w-4 text-zinc-600" />;
  }
}

function stepOutput(s: OrchestratorState, key: string): string {
  if (key === "plan") return s.planOutput;
  if (key === "ship") {
    const parts = [];
    if (s.commitMessage) parts.push(`Commit message: ${s.commitMessage}`);
    if (s.commitSha) parts.push(`SHA: ${s.commitSha}`);
    if (s.pushOutput) parts.push("", s.pushOutput);
    return parts.join("\n");
  }
  const m = key.match(/^r(\d+)-(code|verify|review)$/);
  if (!m) return "";
  const r = s.rounds.find((x) => x.index === Number(m[1]));
  if (!r) return "";
  return m[2] === "code" ? r.codeOutput : m[2] === "verify" ? r.verifyOutput : r.reviewOutput;
}

function DiffView({ diff }: { diff: string }) {
  if (!diff.trim()) return <Empty text="Chưa có diff." />;
  return (
    <div className="font-mono text-[12px] leading-[1.55]">
      {diff.split("\n").map((line, i) => {
        const cls =
          line.startsWith("diff --git")
            ? "mt-3 border-t border-white/[0.06] pt-2 font-semibold text-zinc-200"
            : line.startsWith("+") && !line.startsWith("+++")
              ? "bg-emerald-500/[0.08] text-emerald-300"
              : line.startsWith("-") && !line.startsWith("---")
                ? "bg-rose-500/[0.08] text-rose-300"
                : line.startsWith("@@")
                  ? "text-indigo-300"
                  : "text-zinc-400";
        return (
          <div key={i} className={`whitespace-pre-wrap break-all px-2 ${cls}`}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-full min-h-[160px] items-center justify-center text-[13px] text-zinc-600">{text}</div>;
}

interface Props {
  live: OrchestratorState;
  viewing: OrchestratorState | null;
  onExitViewing: () => void;
  settings: Settings;
  rememberWorkdir: (d: string) => void;
  onOpenSettings: () => void;
}

export function PipelineView({ live, viewing, onExitViewing, settings, rememberWorkdir, onOpenSettings }: Props) {
  const s = viewing ?? live;
  const readOnly = !!viewing;
  const [task, setTask] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null); // null = theo dõi trực tiếp
  const [tab, setTab] = useState<"log" | "diff" | "files">("log");
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [showRecent, setShowRecent] = useState(false);
  const [project, setProject] = useState<ProjectConfig | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [autoContinue, setAutoContinue] = useState(false);
  const autoRef = useRef(autoContinue);
  autoRef.current = autoContinue;
  const logRef = useRef<HTMLDivElement>(null);
  const eff = effectiveOptions(settings, project);

  const [cfgTick, setCfgTick] = useState(0);
  // Sửa .quotaflow.json bên ngoài rồi quay lại app -> đọc lại kế hoạch.
  useEffect(() => {
    const onFocus = () => setCfgTick((t) => t + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(() => {
    setProjectError(null);
    if (!settings.workdir) {
      setProject(null);
      return;
    }
    invoke<ProjectConfig | null>("read_project_config", { workdir: settings.workdir })
      .then(setProject)
      .catch((e) => setProjectError(String(e)));
  }, [settings.workdir, live.running, cfgTick]);

  useEffect(() => {
    if (!live.running) invoke<RunSummary[]>("list_runs").then(setRuns).catch(() => {});
  }, [live.running, live.id]);

  const steps = useMemo(() => buildSteps(s), [s]);
  const followKey = steps.filter((x) => x.status === "active").pop()?.key ?? steps[steps.length - 1]?.key ?? "";
  const totals = useMemo(() => {
    const t = { claude: 0, codex: 0 };
    const roles = rolesOf(s);
    t[roles.planner] += claudeFresh(s.planTokens);
    for (const r of s.rounds) {
      t[roles.reviewer] += claudeFresh(r.reviewTokens);
      t[roles.coder] += r.codeTokens ?? 0;
    }
    return t;
  }, [s]);
  const currentKey = selected ?? followKey;
  const output = stepOutput(s, currentKey);
  const currentStep = steps.find((x) => x.key === currentKey);

  useEffect(() => {
    if (!s.running) return;
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [s.running]);

  useEffect(() => {
    setSelected(null);
    setTab("log");
  }, [viewing?.id]);

  useEffect(() => {
    if (selected === null && tab === "log" && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [output, selected, tab]);

  const pickFolder = async () => {
    const dir = await open({ directory: true, multiple: false, defaultPath: settings.workdir || undefined });
    if (typeof dir === "string") rememberWorkdir(dir);
  };

  const run = async () => {
    if (!task.trim() || !settings.workdir || live.running) return;
    setLocalError(null);
    setSelected(null);
    setTab("log");
    rememberWorkdir(settings.workdir);
    try {
      await invoke("run_dual_ai", { workdir: settings.workdir, task, options: toRunOptions(settings) });
    } catch (err) {
      setLocalError(String(err));
    }
  };

  const runItem = async (id: string) => {
    if (!settings.workdir || live.running) return;
    const workdir = settings.workdir;
    setLocalError(null);
    setSelected(null);
    setTab("log");
    let current: string | undefined = id;
    while (current) {
      try {
        await invoke("run_dual_ai", { workdir, task: "", options: toRunOptions(settings), planItem: current });
      } catch (err) {
        setLocalError(String(err));
        break;
      }
      const st = await invoke<OrchestratorState>("get_current_run");
      const list = await invoke<RunSummary[]>("list_runs");
      setRuns(list);
      if (!autoRef.current || st.outcome !== "pushed") break;
      const cfg = await invoke<ProjectConfig | null>("read_project_config", { workdir }).catch(() => null);
      current = cfg?.plan.find((it) => planItemStatus(it, list, workdir, null).status === "pending")?.id;
    }
  };

  const cancel = () => {
    setAutoContinue(false);
    invoke("cancel_dual_ai").catch(console.error);
  };

  const meta = OUTCOME_META[s.running ? "running" : s.outcome] ?? OUTCOME_META.idle;
  const elapsed = s.startedAt ? (s.finishedAt ?? now) - s.startedAt : 0;
  const errorText = s.error || (localError && localError !== s.error ? localError : null);
  const canRun = !!task.trim() && !!settings.workdir && !live.running;

  return (
    <>
      <PageHeader
        title={
          readOnly ? (
            <span className="flex items-center gap-2">
              <button onClick={onExitViewing} className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-white">
                <ArrowLeft className="h-4 w-4" />
              </button>
              Phiên {s.id}
            </span>
          ) : (
            "Pipeline"
          )
        }
        subtitle={
          readOnly
            ? s.workdir
            : `${AGENT_LABEL[eff.coder]} code → kiểm tra → ${AGENT_LABEL[eff.reviewer]} review → lặp đến khi duyệt → push`
        }
        actions={
          s.id && (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium ring-1 ${meta.tone}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
              {meta.label}
              {s.startedAt > 0 && <span className="tabular-nums text-zinc-400">· {formatDuration(elapsed)}</span>}
            </span>
          )
        }
      />

      <div className="flex min-h-0 flex-1">
        {/* Cột trái: soạn task + timeline */}
        <section className="flex w-[400px] shrink-0 flex-col border-r border-white/[0.06]">
          {!readOnly && (
            <div className="space-y-3 border-b border-white/[0.06] p-4">
              <div className="relative">
                <div className="flex gap-2">
                  <button
                    onClick={() => setShowRecent((v) => !v)}
                    disabled={live.running}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2 text-left ring-1 ring-white/[0.08] hover:ring-white/[0.15] disabled:opacity-50"
                    title={settings.workdir}
                  >
                    <GitBranch className="h-4 w-4 shrink-0 text-zinc-500" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium">
                        {settings.workdir ? projectName(settings.workdir) : "Chọn repo…"}
                      </div>
                      <div className="truncate text-[11px] text-zinc-500">{settings.workdir || "Thư mục git để agent làm việc"}</div>
                    </div>
                    <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" />
                  </button>
                  <button
                    onClick={pickFolder}
                    disabled={live.running}
                    title="Chọn thư mục"
                    className="rounded-lg bg-white/[0.03] px-2.5 text-zinc-400 ring-1 ring-white/[0.08] hover:text-white hover:ring-white/[0.15] disabled:opacity-50"
                  >
                    <FolderOpen className="h-4 w-4" />
                  </button>
                </div>
                {showRecent && (
                  <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg bg-[#171A23] shadow-xl ring-1 ring-white/10">
                    {settings.recentWorkdirs.length === 0 && (
                      <div className="px-3 py-2 text-[12px] text-zinc-500">Chưa có repo gần đây — bấm nút thư mục.</div>
                    )}
                    {settings.recentWorkdirs.map((d) => (
                      <button
                        key={d}
                        onClick={() => {
                          rememberWorkdir(d);
                          setShowRecent(false);
                        }}
                        className="block w-full truncate px-3 py-2 text-left text-[12px] text-zinc-300 hover:bg-white/[0.06]"
                      >
                        <span className="font-medium text-zinc-100">{projectName(d)}</span>
                        <span className="ml-2 text-zinc-500">{d}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <textarea
                rows={3}
                value={task}
                onChange={(e) => setTask(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run();
                }}
                disabled={live.running}
                placeholder="Task tự do (hoặc chạy task trong Kế hoạch bên dưới)…"
                className="w-full resize-none rounded-lg bg-white/[0.03] px-3 py-2.5 text-[13px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 ring-1 ring-white/[0.08] focus:outline-none focus:ring-indigo-400/50 disabled:opacity-50"
              />

              <button
                onClick={onOpenSettings}
                className="flex w-full flex-wrap gap-1.5 text-left"
                title="Đổi trong Cài đặt"
              >
                {project && <Chip icon={<FileCode2 className="h-3 w-3" />}>.quotaflow.json · {project.protectedPaths.length} vùng bảo vệ</Chip>}
                <Chip icon={<RotateCw className="h-3 w-3" />}>Lặp đến khi LGTM · tối đa {eff.maxRounds}</Chip>
                <Chip icon={<Workflow className="h-3 w-3" />}>
                  {eff.usePlan ? `Plan: ${AGENT_LABEL[eff.planner]}` : "Bỏ plan"} · Code: {AGENT_LABEL[eff.coder]} · Review: {AGENT_LABEL[eff.reviewer]}
                </Chip>
                <Chip icon={<ShieldCheck className="h-3 w-3" />}>{eff.verifyCmd ? eff.verifyCmd : "Không có lệnh kiểm tra"}</Chip>
                <Chip icon={<GitCommitHorizontal className="h-3 w-3" />}>
                  {!eff.autoCommit ? "Không tự commit" : eff.autoPush ? `Commit + push → ${eff.pushBranch}` : "Chỉ commit"}
                </Chip>
              </button>

              {live.running ? (
                <button
                  onClick={cancel}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-rose-500/15 py-2 text-[13px] font-semibold text-rose-200 ring-1 ring-rose-400/30 hover:bg-rose-500/25"
                >
                  <Square className="h-3.5 w-3.5 fill-current" /> Dừng phiên
                </button>
              ) : (
                <button
                  onClick={run}
                  disabled={!canRun}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-500 py-2 text-[13px] font-semibold text-white shadow-[0_6px_20px_-6px_rgba(99,102,241,0.6)] transition hover:bg-indigo-400 disabled:opacity-40 disabled:shadow-none"
                >
                  <Play className="h-3.5 w-3.5 fill-current" /> Chạy
                  <span className="ml-1 rounded bg-white/15 px-1.5 text-[10px] font-medium">⌘↵</span>
                </button>
              )}
            </div>
          )}

          {/* Timeline */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {!readOnly && projectError && (
              <div className="mb-4 rounded-lg bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200 ring-1 ring-rose-400/25">{projectError}</div>
            )}
            {!readOnly && project && project.plan.length > 0 && (
              <PlanPanel
                items={project.plan}
                runs={runs}
                workdir={settings.workdir}
                liveItemId={live.running ? live.planItemId : null}
                busy={live.running}
                autoContinue={autoContinue}
                onToggleAuto={setAutoContinue}
                onRun={runItem}
              />
            )}
            {s.task && (
              <div className="mb-4 rounded-lg bg-white/[0.025] p-3 ring-1 ring-white/[0.05]">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Task{s.planItemId ? ` · ${s.planItemId} ${s.planItemTitle ?? ""}` : ""}
                </div>
                <div className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-zinc-300">{s.task}</div>
                {s.branch && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-500">
                    <GitBranch className="h-3 w-3" /> {s.branch} @ {shortSha(s.baseSha)}
                  </div>
                )}
              </div>
            )}

            {steps.length === 0 ? (
              <Empty text="Chưa có phiên nào. Nhập task và bấm Chạy." />
            ) : (
              <ol className="relative space-y-1">
                {steps.map((st, i) => {
                  const newRound = st.round !== undefined && (i === 0 || steps[i - 1].round !== st.round);
                  const active = currentKey === st.key;
                  return (
                    <li key={st.key}>
                      {newRound && (
                        <div className="mb-1 mt-3 flex items-center gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                          Vòng {st.round}
                          <span className="h-px flex-1 bg-white/[0.06]" />
                        </div>
                      )}
                      <button
                        onClick={() => setSelected(st.key)}
                        className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                          active ? "bg-white/[0.07] ring-1 ring-white/[0.12]" : "hover:bg-white/[0.035]"
                        }`}
                      >
                        <StatusIcon status={st.status} />
                        <div className="min-w-0 flex-1">
                          <div className={`text-[13px] font-medium ${st.status === "skipped" ? "text-zinc-600" : "text-zinc-100"}`}>{st.title}</div>
                          {(st.badge || st.tokens) && (
                            <div className="truncate text-[11px] text-zinc-500">
                              {st.badge}
                              {st.badge && st.tokens ? " · " : ""}
                              {st.tokens && <span className="tabular-nums text-zinc-600">{st.tokens}</span>}
                            </div>
                          )}
                        </div>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${AGENT_META[st.agent].cls}`}>
                          {AGENT_META[st.agent].label}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </section>

        {/* Cột phải: chi tiết */}
        <section className="flex min-w-0 flex-1 flex-col">
          {errorText && (
            <div
              className={`mx-4 mt-4 flex gap-2 rounded-lg px-3 py-2.5 text-[12.5px] ring-1 ${
                s.outcome === "needs_attention" || (s.outcome === "committed" && s.error)
                  ? "bg-amber-500/10 text-amber-200 ring-amber-400/25"
                  : "bg-rose-500/10 text-rose-200 ring-rose-400/25"
              }`}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="whitespace-pre-wrap">{errorText}</span>
            </div>
          )}
          {s.outcome === "pushed" && (
            <div className="mx-4 mt-4 flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2.5 text-[12.5px] text-emerald-200 ring-1 ring-emerald-400/25">
              <Check className="h-4 w-4" />
              Claude duyệt sau {s.rounds.length} vòng — đã push <code className="font-mono">{shortSha(s.commitSha)}</code> lên{" "}
              <b>{s.pushBranch}</b>: {s.commitMessage}
            </div>
          )}

          <div className="flex items-center gap-1 border-b border-white/[0.06] px-4 pt-3">
            <Tab active={tab === "log"} onClick={() => setTab("log")} icon={<ScrollText className="h-3.5 w-3.5" />}>
              {currentStep ? `${currentStep.title}${currentStep.round ? ` · vòng ${currentStep.round}` : ""}` : "Nhật ký"}
            </Tab>
            <Tab active={tab === "diff"} onClick={() => setTab("diff")} icon={<FileDiff className="h-3.5 w-3.5" />}>
              Diff
            </Tab>
            <Tab active={tab === "files"} onClick={() => setTab("files")} icon={<FileCode2 className="h-3.5 w-3.5" />}>
              File {s.changedFiles.length > 0 && <span className="text-zinc-500">({s.changedFiles.length})</span>}
            </Tab>
            <div className="ml-auto pb-2">
              {selected !== null && s.running && (
                <button
                  onClick={() => setSelected(null)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-200 ring-1 ring-indigo-400/30 hover:bg-indigo-500/25"
                >
                  <Radio className="h-3 w-3" /> Theo dõi trực tiếp
                </button>
              )}
            </div>
          </div>

          <div ref={logRef} className="min-h-0 flex-1 select-text overflow-y-auto bg-[#08090D] p-4">
            {tab === "log" &&
              (output ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.6] text-zinc-300">{output}</pre>
              ) : (
                <Empty
                  text={
                    currentStep?.status === "active"
                      ? "Đang chờ output…"
                      : currentStep?.status === "skipped"
                        ? "Bước này được bỏ qua."
                        : s.id
                          ? "Chưa có output cho bước này."
                          : "Output của từng bước sẽ hiện ở đây."
                  }
                />
              ))}
            {tab === "diff" && <DiffView diff={s.diffOutput} />}
            {tab === "files" &&
              (s.changedFiles.length === 0 ? (
                <Empty text="Chưa có file thay đổi." />
              ) : (
                <ul className="space-y-1 font-mono text-[12px]">
                  {s.changedFiles.map((f) => {
                    const [st, ...rest] = f.split(/\s+/);
                    const tone = st.startsWith("A") ? "text-emerald-400" : st.startsWith("D") ? "text-rose-400" : "text-amber-300";
                    return (
                      <li key={f} className="flex gap-3 rounded px-2 py-1 hover:bg-white/[0.03]">
                        <span className={`w-4 font-bold ${tone}`}>{st[0]}</span>
                        <span className="text-zinc-300">{rest.join(" ")}</span>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </div>

          <footer className="flex items-center gap-4 border-t border-white/[0.06] px-4 py-2 text-[11px] text-zinc-500">
            <span className="flex items-center gap-1.5">
              <Terminal className="h-3 w-3" />
              {s.round > 0 ? `Vòng ${s.round}/${s.maxRounds}` : "—"}
            </span>
            {s.branch && (
              <span className="flex items-center gap-1.5">
                <GitBranch className="h-3 w-3" /> {s.branch}
                {s.pushBranch ? ` → origin/${s.pushBranch}` : ""}
              </span>
            )}
            {s.commitSha && <span className="font-mono">{shortSha(s.commitSha)}</span>}
            {(totals.claude > 0 || totals.codex > 0) && (
              <span className="ml-auto tabular-nums">
                Token: <span className="text-orange-300/80">Claude {fmtTokens(totals.claude)}</span> ·{" "}
                <span className="text-sky-300/80">Codex {fmtTokens(totals.codex)}</span>
              </span>
            )}
          </footer>
        </section>
      </div>
    </>
  );
}

function Chip({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-400 ring-1 ring-white/[0.06] hover:text-zinc-200">
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

function Tab({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 pb-2 pt-1 text-[12.5px] font-medium transition ${
        active ? "border-indigo-400 text-white" : "border-transparent text-zinc-500 hover:text-zinc-300"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}
