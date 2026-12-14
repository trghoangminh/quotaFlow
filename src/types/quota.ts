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
  | "no_changes";

export interface RoundState {
  index: number;
  status: RoundStatus;
  codeOutput: string;
  verifyOutput: string;
  reviewOutput: string;
  changedFiles: string[];
  diffStat: string;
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
  maxRounds: number;
  round: number;
  planOutput: string;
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
  startedAt: number;
  finishedAt: number | null;
}

export interface RunOptions {
  maxRounds: number;
  verifyCmd: string;
  autoCommit: boolean;
  autoPush: boolean;
  pushBranch: string;
}
