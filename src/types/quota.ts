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
  | "plan"
  | "code"
  | "review"
  | "done"
  | "error";

export interface OrchestratorState {
  running: boolean;
  phase: OrchestratorPhase;
  round: number;
  maxRounds: number;
  planOutput: string;
  codeOutput: string;
  reviewOutput: string;
  diffOutput: string;
  changedFiles: string[];
  error: string | null;
}
