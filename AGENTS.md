# QuotaFlow Project Instructions

- When the user asks to use the **dual-AI** workflow (or asks Claude to plan/review and Codex to code/fix), read and follow the skill at `./.agents/skills/dual-ai-orchestrator/SKILL.md`.
- On Windows PowerShell, always use `npm.cmd`, `claude.cmd`, and `codex.cmd` to avoid `.ps1` execution policy blocks.
- For Rust checks/builds in `src-tauri`, prepend `$env:USERPROFILE\.cargo\bin` to `$env:Path`.
