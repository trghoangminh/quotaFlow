import { useCallback, useState } from "react";
import { ProjectConfig, RunOptions } from "../types/quota";

export interface Settings extends RunOptions {
  workdir: string;
  recentWorkdirs: string[];
}

const KEY = "quotaflow.settings.v2";

export const DEFAULT_SETTINGS: Settings = {
  workdir: "",
  recentWorkdirs: [],
  maxRounds: 8,
  verifyCmd: "",
  autoCommit: true,
  autoPush: true,
  pushBranch: "main",
  usePlan: false,
  claudeEffort: "medium",
  claudeModel: "",
  planner: "claude",
  coder: "codex",
  reviewer: "claude",
};

export const AGENT_LABEL = { claude: "Claude", codex: "Codex" } as const;

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(load);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const rememberWorkdir = useCallback((dir: string) => {
    setSettings((prev) => {
      const recent = [dir, ...prev.recentWorkdirs.filter((d) => d !== dir)].slice(0, 6);
      const next = { ...prev, workdir: dir, recentWorkdirs: recent };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  return { settings, update, rememberWorkdir };
}

/** Cài đặt hiệu lực = cài đặt app, ghi đè bởi .quotaflow.json của repo (giống backend). */
export function effectiveOptions(s: Settings, c: ProjectConfig | null): RunOptions {
  const o = toRunOptions(s);
  if (!c) return o;
  const pick = <T,>(v: T | null | undefined, d: T): T => (v === null || v === undefined ? d : v);
  const autoCommit = pick(c.autoCommit, o.autoCommit);
  return {
    maxRounds: pick(c.maxRounds, o.maxRounds),
    verifyCmd: pick(c.verifyCmd, o.verifyCmd),
    autoCommit,
    autoPush: pick(c.autoPush, o.autoPush) && autoCommit,
    pushBranch: pick(c.pushBranch, o.pushBranch),
    usePlan: pick(c.usePlan, o.usePlan),
    claudeEffort: pick(c.claudeEffort, o.claudeEffort),
    claudeModel: pick(c.claudeModel, o.claudeModel),
    planner: pick(c.planner, o.planner),
    coder: pick(c.coder, o.coder),
    reviewer: pick(c.reviewer, o.reviewer),
  };
}

export function toRunOptions(s: Settings): RunOptions {
  return {
    maxRounds: s.maxRounds,
    verifyCmd: s.verifyCmd,
    autoCommit: s.autoCommit,
    autoPush: s.autoCommit && s.autoPush,
    pushBranch: s.pushBranch,
    usePlan: s.usePlan,
    claudeEffort: s.claudeEffort,
    claudeModel: s.claudeModel,
    planner: s.planner,
    coder: s.coder,
    reviewer: s.reviewer,
  };
}
