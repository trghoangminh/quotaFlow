use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorState {
    pub running: bool,
    pub phase: String, // "idle" | "plan" | "code" | "review" | "done" | "error"
    pub round: u8,
    pub max_rounds: u8,
    pub plan_output: String,
    pub code_output: String,
    pub review_output: String,
    pub diff_output: String,
    pub changed_files: Vec<String>,
    pub error: Option<String>,
}

impl Default for OrchestratorState {
    fn default() -> Self {
        Self {
            running: false,
            phase: "idle".into(),
            round: 0,
            max_rounds: 2,
            plan_output: String::new(),
            code_output: String::new(),
            review_output: String::new(),
            diff_output: String::new(),
            changed_files: Vec::new(),
            error: None,
        }
    }
}

fn emit_state(app: &AppHandle, state: &OrchestratorState) {
    let _ = app.emit("orchestrator-update", state);
}

fn build_cli_command(program: &str, args: &[&str], workdir: &str) -> Command {
    #[cfg(target_os = "windows")]
    {
        let bin = match program {
            "claude" => "claude.cmd",
            "codex" => "codex.cmd",
            other => other,
        };
        let mut cmd = Command::new("cmd");
        let mut full_args = vec!["/c", bin];
        full_args.extend_from_slice(args);
        cmd.args(&full_args).current_dir(workdir);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = Command::new(program);
        cmd.args(args).current_dir(workdir);
        let current_path = std::env::var("PATH").unwrap_or_default();
        cmd.env(
            "PATH",
            format!("/opt/homebrew/bin:/usr/local/bin:{current_path}"),
        );
        cmd
    }
}

async fn run_cmd_streaming<F>(
    program: &str,
    args: &[&str],
    workdir: &str,
    stdin_data: Option<&str>,
    cancel_flag: &AtomicBool,
    mut on_line: F,
) -> Result<String, String>
where
    F: FnMut(&str),
{
    let mut cmd = build_cli_command(program, args, workdir);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    if stdin_data.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {program}: {e}"))?;

    if let Some(input) = stdin_data {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let mut out_lines = Vec::new();
    let mut err_lines = Vec::new();

    let mut out_reader = stdout.map(|s| BufReader::new(s).lines());
    let mut err_reader = stderr.map(|s| BufReader::new(s).lines());

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            return Err("Cancelled by user".into());
        }

        let mut any_open = false;

        if let Some(reader) = out_reader.as_mut() {
            any_open = true;
            tokio::select! {
                res = reader.next_line() => {
                    match res {
                        Ok(Some(line)) => {
                            on_line(&line);
                            out_lines.push(line);
                        }
                        _ => { out_reader = None; }
                    }
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(120)) => {}
            }
        }

        if let Some(reader) = err_reader.as_mut() {
            any_open = true;
            tokio::select! {
                res = reader.next_line() => {
                    match res {
                        Ok(Some(line)) => {
                            err_lines.push(line);
                        }
                        _ => { err_reader = None; }
                    }
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(40)) => {}
            }
        }

        if !any_open {
            break;
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed waiting on {program}: {e}"))?;

    let stdout_str = out_lines.join("\n").trim().to_string();
    let stderr_str = err_lines.join("\n").trim().to_string();

    if !status.success() {
        let detail = if stderr_str.is_empty() {
            stdout_str
        } else {
            stderr_str
        };
        return Err(format!("{program} exited with {status}: {detail}"));
    }

    Ok(if stdout_str.is_empty() {
        stderr_str
    } else {
        stdout_str
    })
}

async fn collect_git_state(workdir: &str, cancel_flag: &AtomicBool) -> (Vec<String>, String) {
    let status = run_cmd_streaming("git", &["status", "--short"], workdir, None, cancel_flag, |_| {})
        .await
        .unwrap_or_default();

    let files: Vec<String> = status
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let diff = run_cmd_streaming("git", &["diff"], workdir, None, cancel_flag, |_| {})
        .await
        .unwrap_or_default();

    (files, diff)
}

#[tauri::command]
pub async fn run_dual_ai(
    workdir: String,
    task: String,
    auto_fix: Option<bool>,
    app: AppHandle,
) -> Result<(), String> {
    if task.trim().is_empty() {
        return Err("Task prompt cannot be empty".into());
    }
    if !Path::new(&workdir).exists() {
        return Err(format!("Directory does not exist: {workdir}"));
    }

    let app_state = app.state::<crate::AppState>();
    if app_state.orchestrator_running.swap(true, Ordering::SeqCst) {
        return Err("Dual-AI pipeline is already running".into());
    }

    let cancel_flag = &app_state.orchestrator_cancel;
    cancel_flag.store(false, Ordering::SeqCst);

    let max_rounds: u8 = if auto_fix.unwrap_or(true) { 2 } else { 1 };
    let result = execute_pipeline(&app, &workdir, &task, max_rounds, cancel_flag).await;

    app_state.orchestrator_running.store(false, Ordering::SeqCst);
    crate::refresh_and_emit(&app, true).await;
    result
}

#[tauri::command]
pub fn cancel_dual_ai(app: AppHandle) {
    let app_state = app.state::<crate::AppState>();
    app_state.orchestrator_cancel.store(true, Ordering::SeqCst);
}

async fn execute_pipeline(
    app: &AppHandle,
    workdir: &str,
    task: &str,
    max_rounds: u8,
    cancel_flag: &AtomicBool,
) -> Result<(), String> {
    let mut ui = OrchestratorState {
        running: true,
        phase: "plan".into(),
        round: 1,
        max_rounds,
        ..Default::default()
    };
    emit_state(app, &ui);

    // Phase 1: Claude Plan
    let plan_prompt = format!(
        "Analyze this task in the current repository and return a concise, actionable implementation plan (files to edit, key changes, edge cases). Do NOT edit files. Task: {task}"
    );
    let plan = match run_cmd_streaming("claude", &["-p", &plan_prompt], workdir, None, cancel_flag, |line| {
        if !ui.plan_output.is_empty() {
            ui.plan_output.push('\n');
        }
        ui.plan_output.push_str(line);
        emit_state(app, &ui);
    })
    .await
    {
        Ok(out) => out,
        Err(e) => {
            ui.running = false;
            ui.phase = if cancel_flag.load(Ordering::SeqCst) { "idle".into() } else { "error".into() };
            ui.error = Some(e.clone());
            emit_state(app, &ui);
            return Err(e);
        }
    };
    ui.plan_output = plan.clone();

    let mut last_review = String::new();

    for round in 1..=max_rounds {
        ui.round = round;
        ui.phase = "code".into();
        if round > 1 {
            ui.code_output.push_str(&format!("\n\n--- Auto-Fix Round {round} ---\n"));
        }
        emit_state(app, &ui);

        // Phase 2: Codex Code & Fix
        let code_prompt = if round == 1 {
            format!(
                "Implement the following plan in this repository, fix any compile/test issues, and summarize changes.\n\nTask: {task}\n\nPlan:\n{plan}"
            )
        } else {
            format!(
                "Fix the issues found during code review, then re-run build/tests to verify.\n\nOriginal Task: {task}\n\nReview Findings:\n{last_review}"
            )
        };

        let code_res = run_cmd_streaming(
            "codex",
            &["exec", "--sandbox", "workspace-write", &code_prompt],
            workdir,
            None,
            cancel_flag,
            |line| {
                if !ui.code_output.is_empty() {
                    ui.code_output.push('\n');
                }
                ui.code_output.push_str(line);
                emit_state(app, &ui);
            },
        )
        .await;

        if let Err(e) = code_res {
            ui.running = false;
            ui.phase = if cancel_flag.load(Ordering::SeqCst) { "idle".into() } else { "error".into() };
            ui.error = Some(e.clone());
            emit_state(app, &ui);
            return Err(e);
        }

        let (files, diff) = collect_git_state(workdir, cancel_flag).await;
        ui.changed_files = files;
        ui.diff_output = diff.clone();

        // Phase 3: Claude Review
        ui.phase = "review".into();
        if round > 1 {
            ui.review_output.push_str(&format!("\n\n--- Review Round {round} ---\n"));
        }
        emit_state(app, &ui);

        let review_input = if diff.is_empty() {
            format!("No git diff detected. Codex output:\n{}", ui.code_output)
        } else {
            diff
        };

        let review_res = run_cmd_streaming(
            "claude",
            &[
                "-p",
                "Review this git diff for bugs, regressions, edge cases, and code quality. Start with 'LGTM' if clean, or list concrete issues to fix.",
            ],
            workdir,
            Some(&review_input),
            cancel_flag,
            |line| {
                if !ui.review_output.is_empty() {
                    ui.review_output.push('\n');
                }
                ui.review_output.push_str(line);
                emit_state(app, &ui);
            },
        )
        .await;

        match review_res {
            Ok(out) => {
                last_review = out;
                let normalized = last_review.trim().to_uppercase();
                if normalized.starts_with("LGTM") || normalized.contains("\nLGTM") {
                    break;
                }
            }
            Err(e) => {
                ui.running = false;
                ui.phase = if cancel_flag.load(Ordering::SeqCst) { "idle".into() } else { "error".into() };
                ui.error = Some(e.clone());
                emit_state(app, &ui);
                return Err(e);
            }
        }
    }

    ui.running = false;
    ui.phase = "done".into();
    emit_state(app, &ui);
    Ok(())
}
