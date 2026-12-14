import { useCallback, useState } from "react";
import { RunOptions } from "../types/quota";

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
};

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
  };
}
