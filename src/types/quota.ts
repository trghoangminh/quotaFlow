export interface WindowUsage {
  usedPercent: number;
  resetsAt: number | null;
}

export type ProviderStatus =
  | { kind: "ok" }
  | { kind: "notLoggedIn" }
  | { kind: "tokenExpired" }
  | { kind: "rateLimited" }
  | { kind: "error"; message: string };

export interface QuotaSnapshot {
  provider: "claude" | "codex" | string;
  planType: string | null;
  session5h: WindowUsage | null;
  weekly7d: WindowUsage | null;
  source: "api" | "local_log" | "none" | string;
  status: ProviderStatus;
  updatedAt: number;
}

export type OrchestratorPhase =
  | "idle"
  | "preflight"
  | "plan"
  | "code"
  | "verify"
  | "review"
  | "commit"
  | "push"
  | "done"
  | "needs_attention"
  | "error"
  | "cancelled";

export type RunOutcome =
  | "idle"
  | "running"
  | "pushed"
  | "committed"
  | "approved"
  | "needs_attention"
  | "error"
  | "cancelled";

export type RoundStatus =
  | "code"
  | "verify"
  | "review"
  | "lgtm"
  | "changes"
  | "verify_failed"
  | "no_changes"
  | "protected"
  | "hook_failed";

export interface TokenUsage {
  input: number;
  cacheRead: number;
  output: number;
}

export interface RoundState {
  index: number;
  status: RoundStatus;
  codeOutput: string;
  verifyOutput: string;
  reviewOutput: string;
  changedFiles: string[];
  diffStat: string;
  codeTokens: number | null;
  reviewTokens: TokenUsage | null;
  resumed: boolean;
  startedAt: number;
  finishedAt: number | null;
}

export interface OrchestratorState {
  id: string;
  running: boolean;
  phase: OrchestratorPhase;
  outcome: RunOutcome;
  task: string;
  workdir: string;
  branch: string;
  baseSha: string;
  pushBranch: string;
  verifyCmd: string;
  usePlan: boolean;
  planner: AgentId;
  coder: AgentId;
  reviewer: AgentId;
  protectedPaths: string[];
  projectConfig: boolean;
  planItemId: string | null;
  planItemTitle: string | null;
  maxRounds: number;
  round: number;
  planOutput: string;
  planTokens: TokenUsage | null;
  rounds: RoundState[];
  diffOutput: string;
  changedFiles: string[];
  commitSha: string | null;
  commitMessage: string | null;
  pushOutput: string;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface RunSummary {
  id: string;
  task: string;
  workdir: string;
  outcome: RunOutcome;
  rounds: number;
  commitSha: string | null;
  planItemId: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface PlanItem {
  id: string;
  title: string;
  task: string;
  usePlan?: boolean | null;
  maxRounds?: number | null;
  planner?: AgentId | null;
  coder?: AgentId | null;
  reviewer?: AgentId | null;
}

export type AgentId = "claude" | "codex";

export interface ProjectConfig {
  maxRounds?: number | null;
  verifyCmd?: string | null;
  autoCommit?: boolean | null;
  autoPush?: boolean | null;
  pushBranch?: string | null;
  usePlan?: boolean | null;
  claudeEffort?: string | null;
  claudeModel?: string | null;
  planner?: AgentId | null;
  coder?: AgentId | null;
  reviewer?: AgentId | null;
  protectedPaths: string[];
  note?: string | null;
  plan: PlanItem[];
}

export interface RunOptions {
  maxRounds: number;
  verifyCmd: string;
  autoCommit: boolean;
  autoPush: boolean;
  pushBranch: string;
  usePlan: boolean;
  claudeEffort: string;
  claudeModel: string;
  planner: AgentId;
  coder: AgentId;
  reviewer: AgentId;
}
