---
name: dual-ai-orchestrator
description: >-
  Coordinate Claude (Plan & Review) and Codex (Coding & Fixbug) inside
  C:\minh.truong\quotaFlow using subscription CLIs (`claude.cmd` and `codex.cmd`).
  Use when the user asks to build a feature, refactor, or fix a bug with the
  dual-AI workflow (Claude plans & reviews, Codex codes & fixes).
---

# Dual-AI Orchestrator (Claude Plan/Review + Codex Code/Fix)

Follow this 3-phase loop strictly whenever orchestrating tasks in `C:\minh.truong\quotaFlow`.

## Prerequisites (Windows PowerShell)
- Always invoke `claude.cmd` and `codex.cmd` (not `.ps1` wrappers).
- Ensure Cargo is on PATH when Codex/verification runs Rust builds:
  `$env:Path = "$env:USERPROFILE\.cargo\bin;" + $env:Path`

## Phase 1: Plan (Claude)
Ask Claude to analyze the codebase and produce a concise, actionable implementation plan (read-only; do NOT edit files yet):

```powershell
claude.cmd -p "Analyze the request and relevant files in C:\minh.truong\quotaFlow. Return: (1) root cause or architecture approach, (2) exact files to edit, (3) edge cases and verification steps. Request: <USER_TASK>"
```

Review Claude's plan briefly and confirm the scope is clear.

## Phase 2: Code & Fixbug (Codex)
Delegate implementation, bug fixing, and build/test verification to Codex:

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;" + $env:Path
codex.cmd exec --sandbox workspace-write "Implement the following plan in C:\minh.truong\quotaFlow, then run npm.cmd run build and cargo check (in src-tauri) to verify zero errors. Plan: <CLAUDE_PLAN>"
```

If build or tests fail, re-run `codex.cmd exec --sandbox workspace-write` with the exact error output until checks pass.

## Phase 3: Review (Claude)
Collect the diff and have Claude review it for bugs, regressions, and code quality:

```powershell
git diff | claude.cmd -p "Review this git diff from C:\minh.truong\quotaFlow. List any bugs, edge-case issues, security risks, or missing checks. Reply 'LGTM' if clean."
```

- If Claude flags issues -> return to **Phase 2** and pass Claude's review notes to `codex.cmd exec --sandbox workspace-write` to fix.
- If Claude replies `LGTM` (or no actionable issues remain) -> run final verification (`npm.cmd run build` / `cargo check`) and report the summary to the user.
