//! Vòng Dual-AI: Claude lập kế hoạch → Codex code → (lệnh kiểm tra) → Claude review
//! → nếu chưa đạt thì đưa feedback lại cho Codex, lặp đến khi Claude duyệt (LGTM)
//! hoặc chạm giới hạn an toàn → commit → push.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const CANCELLED: &str = "Đã huỷ theo yêu cầu";
/// Giới hạn kích thước diff gửi cho reviewer (byte).
const MAX_DIFF_BYTES: usize = 60_000;
/// Claude chỉ được đọc: giảm định nghĩa tool nạp vào context và đảm bảo không sửa file.
const CLAUDE_TOOLS: &str = "Read,Grep,Glob";
/// Khi Claude làm vai code.
const CLAUDE_WRITE_TOOLS: &str = "Read,Grep,Glob,Edit,Write";
/// Giới hạn mỗi luồng output giữ trong bộ nhớ/UI (byte).
const MAX_LOG_BYTES: usize = 400_000;

// ---------------------------------------------------------------------------
// Kiểu dữ liệu gửi cho giao diện và lưu lịch sử
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunOptions {
    /// Giới hạn an toàn số vòng code→review (vòng lặp dừng sớm khi reviewer duyệt).
    pub max_rounds: u8,
    /// Lệnh kiểm tra chạy sau mỗi lượt code (vd: `make lint test`). Rỗng = bỏ qua.
    pub verify_cmd: String,
    pub auto_commit: bool,
    pub auto_push: bool,
    pub push_branch: String,
    /// Cho Claude lập kế hoạch trước (tốn thêm 1 lượt Claude đọc repo).
    pub use_plan: bool,
    /// low | medium | high | xhigh | max ; rỗng = mặc định của CLI
    pub claude_effort: String,
    /// Model Claude (vd: sonnet, opus, haiku); rỗng = mặc định
    pub claude_model: String,
    /// Ai làm từng vai: "claude" | "codex"
    pub planner: String,
    pub coder: String,
    pub reviewer: String,
}

impl Default for RunOptions {
    fn default() -> Self {
        Self {
            max_rounds: 8,
            verify_cmd: String::new(),
            auto_commit: true,
            auto_push: true,
            push_branch: "main".into(),
            use_plan: false,
            claude_effort: "medium".into(),
            claude_model: String::new(),
            planner: "claude".into(),
            coder: "codex".into(),
            reviewer: "claude".into(),
        }
    }
}

/// Cấu hình riêng của repo: `<repo>/.quotaflow.json`. Trường nào có sẽ ghi đè cài đặt trong app.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectConfig {
    pub max_rounds: Option<u8>,
    pub verify_cmd: Option<String>,
    pub auto_commit: Option<bool>,
    pub auto_push: Option<bool>,
    pub push_branch: Option<String>,
    pub use_plan: Option<bool>,
    pub claude_effort: Option<String>,
    pub claude_model: Option<String>,
    pub planner: Option<String>,
    pub coder: Option<String>,
    pub reviewer: Option<String>,
    /// File/thư mục agent không được tự sửa. Chạm vào là dừng, chờ người duyệt.
    /// "a/b.py" khớp đúng file; "dir/" khớp cả thư mục.
    pub protected_paths: Vec<String>,
    /// Ghi chú hiển thị trong app
    pub note: Option<String>,
    /// Hàng đợi task của repo, chạy lần lượt
    pub plan: Vec<PlanItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanItem {
    pub id: String,
    pub title: String,
    pub task: String,
    pub use_plan: Option<bool>,
    pub max_rounds: Option<u8>,
    pub planner: Option<String>,
    pub coder: Option<String>,
    pub reviewer: Option<String>,
}

const PROJECT_CONFIG_FILE: &str = ".quotaflow.json";

fn load_project_config(workdir: &str) -> Result<Option<ProjectConfig>, String> {
    let path = Path::new(workdir).join(PROJECT_CONFIG_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|e| format!("{PROJECT_CONFIG_FILE} sai định dạng: {e}")),
        Err(_) => Ok(None),
    }
}

impl RunOptions {
    fn apply(&mut self, c: &ProjectConfig) {
        if let Some(v) = c.max_rounds {
            self.max_rounds = v;
        }
        if let Some(v) = &c.verify_cmd {
            self.verify_cmd = v.clone();
        }
        if let Some(v) = c.auto_commit {
            self.auto_commit = v;
        }
        if let Some(v) = c.auto_push {
            self.auto_push = v && self.auto_commit;
        }
        if let Some(v) = &c.push_branch {
            self.push_branch = v.clone();
        }
        if let Some(v) = c.use_plan {
            self.use_plan = v;
        }
        if let Some(v) = &c.claude_effort {
            self.claude_effort = v.clone();
        }
        if let Some(v) = &c.claude_model {
            self.claude_model = v.clone();
        }
        self.set_roles(&c.planner, &c.coder, &c.reviewer);
    }

    fn set_roles(&mut self, planner: &Option<String>, coder: &Option<String>, reviewer: &Option<String>) {
        if let Some(v) = planner {
            self.planner = v.clone();
        }
        if let Some(v) = coder {
            self.coder = v.clone();
        }
        if let Some(v) = reviewer {
            self.reviewer = v.clone();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Agent {
    Claude,
    Codex,
}

impl Agent {
    fn parse(v: &str) -> Result<Agent, String> {
        match v.trim().to_ascii_lowercase().as_str() {
            "claude" | "" => Ok(Agent::Claude),
            "codex" => Ok(Agent::Codex),
            other => Err(format!("Vai trò không hợp lệ: '{other}' (chỉ nhận claude hoặc codex)")),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Agent::Claude => "Claude",
            Agent::Codex => "Codex",
        }
    }
    fn id(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
        }
    }
}

/// Các đường dẫn trong output `git diff --name-status` chạm vào vùng cấm.
fn protected_hits(name_status: &[String], protected: &[String]) -> Vec<String> {
    let mut hits = Vec::new();
    for line in name_status {
        for path in line.split('\t').skip(1) {
            let path = path.trim();
            let hit = protected.iter().any(|p| {
                let p = p.trim().trim_start_matches("./");
                if p.is_empty() {
                    return false;
                }
                if let Some(dir) = p.strip_suffix('/') {
                    path == dir || path.starts_with(&format!("{dir}/"))
                } else {
                    path == p || path.starts_with(&format!("{p}/"))
                }
            });
            if hit && !hits.iter().any(|h| h == path) {
                hits.push(path.to_string());
            }
        }
    }
    hits
}

#[tauri::command]
pub fn read_project_config(workdir: String) -> Result<Option<ProjectConfig>, String> {
    load_project_config(&workdir)
}

/// Token Claude của một bước, đọc từ transcript ~/.claude/projects/*/<session>.jsonl
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TokenUsage {
    /// input + cache_creation (token mới đưa vào)
    pub input: u64,
    pub cache_read: u64,
    pub output: u64,
}

impl TokenUsage {
    fn minus(self, before: TokenUsage) -> TokenUsage {
        TokenUsage {
            input: self.input.saturating_sub(before.input),
            cache_read: self.cache_read.saturating_sub(before.cache_read),
            output: self.output.saturating_sub(before.output),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoundState {
    pub index: u8,
    /// code | verify | review | lgtm | changes | verify_failed | no_changes
    pub status: String,
    pub code_output: String,
    pub verify_output: String,
    pub review_output: String,
    pub changed_files: Vec<String>,
    pub diff_stat: String,
    /// Token của lượt code (Codex: "tokens used"; Claude: input mới + output)
    pub code_tokens: Option<u64>,
    pub review_tokens: Option<TokenUsage>,
    /// Vòng này Codex/Claude được nối tiếp phiên cũ (không đọc lại repo từ đầu)
    pub resumed: bool,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OrchestratorState {
    pub id: String,
    pub running: bool,
    /// idle | preflight | plan | code | verify | review | commit | push
    /// | done | needs_attention | error | cancelled
    pub phase: String,
    /// running | pushed | committed | approved | needs_attention | error | cancelled
    pub outcome: String,
    pub task: String,
    pub workdir: String,
    pub branch: String,
    pub base_sha: String,
    pub push_branch: String,
    pub verify_cmd: String,
    pub use_plan: bool,
    /// Ai làm từng vai trong lượt chạy này: "claude" | "codex"
    pub planner: String,
    pub coder: String,
    pub reviewer: String,
    pub protected_paths: Vec<String>,
    /// Đã áp dụng .quotaflow.json của repo
    pub project_config: bool,
    pub plan_item_id: Option<String>,
    pub plan_item_title: Option<String>,
    pub max_rounds: u8,
    pub round: u8,
    pub plan_output: String,
    pub plan_tokens: Option<TokenUsage>,
    pub rounds: Vec<RoundState>,
    pub diff_output: String,
    pub changed_files: Vec<String>,
    pub commit_sha: Option<String>,
    pub commit_message: Option<String>,
    pub push_output: String,
    pub error: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

impl OrchestratorState {
    pub fn idle() -> Self {
        Self {
            phase: "idle".into(),
            outcome: "idle".into(),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub id: String,
    pub task: String,
    pub workdir: String,
    pub outcome: String,
    pub rounds: usize,
    pub commit_sha: Option<String>,
    pub plan_item_id: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

// ---------------------------------------------------------------------------
// Đẩy trạng thái lên giao diện (có giới hạn tần suất)
// ---------------------------------------------------------------------------

struct Ui<'a> {
    app: &'a AppHandle,
    s: OrchestratorState,
    last: Instant,
}

impl<'a> Ui<'a> {
    fn new(app: &'a AppHandle, s: OrchestratorState) -> Self {
        Self {
            app,
            s,
            last: Instant::now(),
        }
    }

    fn emit(&mut self) {
        self.last = Instant::now();
        if let Ok(mut guard) = self.app.state::<crate::AppState>().current_run.lock() {
            *guard = self.s.clone();
        }
        let _ = self.app.emit("orchestrator-update", &self.s);
    }

    fn tick(&mut self) {
        if self.last.elapsed() >= Duration::from_millis(150) {
            self.emit();
        }
    }

    fn set_phase(&mut self, phase: &str) {
        self.s.phase = phase.into();
        self.emit();
    }

    fn cur(&mut self) -> &mut RoundState {
        if self.s.rounds.is_empty() {
            self.s.rounds.push(RoundState::default());
        }
        self.s.rounds.last_mut().expect("round exists")
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn push_line(buf: &mut String, line: &str) {
    if buf.len() > MAX_LOG_BYTES {
        return;
    }
    if !buf.is_empty() {
        buf.push('\n');
    }
    buf.push_str(line);
    if buf.len() > MAX_LOG_BYTES {
        buf.push_str("\n…[log quá dài, phần sau bị ẩn]");
    }
}

fn truncate_bytes(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n\n…[đã cắt bớt {} byte]", &s[..end], s.len() - end)
}

fn tail_lines(s: &str, n: usize) -> String {
    let lines: Vec<&str> = s.lines().collect();
    let start = lines.len().saturating_sub(n);
    lines[start..].join("\n")
}

// ---------------------------------------------------------------------------
// Chạy tiến trình con
// ---------------------------------------------------------------------------

fn extra_path() -> String {
    let mut dirs: Vec<String> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local/bin").display().to_string());
        dirs.push(home.join(".cargo/bin").display().to_string());
    }
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    let current = std::env::var("PATH").unwrap_or_default();
    format!("{}:{current}", dirs.join(":"))
}

fn build_command(program: &str, args: &[&str], workdir: &str) -> Command {
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let bin = match program {
            "claude" => "claude.cmd",
            "codex" => "codex.cmd",
            other => other,
        };
        let mut c = Command::new("cmd");
        let mut full = vec!["/c", bin];
        full.extend_from_slice(args);
        c.args(&full);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new(program);
        c.args(args);
        c.env("PATH", extra_path());
        c
    };

    cmd.current_dir(workdir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("NO_COLOR", "1")
        .kill_on_drop(true);
    cmd
}

struct CmdOut {
    ok: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl CmdOut {
    fn detail(&self) -> String {
        let s = if self.stderr.trim().is_empty() {
            &self.stdout
        } else {
            &self.stderr
        };
        tail_lines(s.trim(), 30)
    }
}

async fn pump<R: AsyncRead + Unpin>(reader: R, is_err: bool, tx: mpsc::UnboundedSender<(bool, String)>) {
    let mut br = BufReader::new(reader);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match br.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf)
                    .trim_end_matches(['\n', '\r'])
                    .to_string();
                if tx.send((is_err, line)).is_err() {
                    break;
                }
            }
        }
    }
}

/// Chạy lệnh, stream từng dòng (stdout lẫn stderr) qua `on_line`.
/// Trả Err chỉ khi không khởi chạy được hoặc bị huỷ; mã thoát khác 0 nằm trong `CmdOut.ok`.
async fn run_streaming<F>(
    program: &str,
    args: &[&str],
    workdir: &str,
    stdin_data: Option<String>,
    cancel: &AtomicBool,
    mut on_line: F,
) -> Result<CmdOut, String>
where
    F: FnMut(bool, &str),
{
    let mut cmd = build_command(program, args, workdir);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.stdin(if stdin_data.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Không chạy được `{program}`: {e}. Đã cài và có trong PATH chưa?"))?;

    if let (Some(input), Some(mut stdin)) = (stdin_data, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = stdin.write_all(input.as_bytes()).await;
            let _ = stdin.shutdown().await;
        });
    }

    let (tx, mut rx) = mpsc::unbounded_channel();
    if let Some(out) = child.stdout.take() {
        tokio::spawn(pump(out, false, tx.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(pump(err, true, tx.clone()));
    }
    drop(tx);

    let mut stdout = String::new();
    let mut stderr = String::new();
    loop {
        tokio::select! {
            msg = rx.recv() => match msg {
                Some((is_err, line)) => {
                    on_line(is_err, &line);
                    push_line(if is_err { &mut stderr } else { &mut stdout }, &line);
                }
                None => break,
            },
            _ = tokio::time::sleep(Duration::from_millis(200)) => {
                if cancel.load(Ordering::SeqCst) {
                    let _ = child.kill().await;
                    return Err(CANCELLED.into());
                }
            }
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Lỗi khi chờ `{program}`: {e}"))?;
    Ok(CmdOut {
        ok: status.success(),
        code: status.code(),
        stdout: stdout.trim().to_string(),
        stderr: stderr.trim().to_string(),
    })
}

/// Lệnh git ngắn, không stream. Trả (thành công, stdout+stderr).
async fn git_raw(workdir: &str, args: &[&str]) -> (bool, String) {
    let mut cmd = build_command("git", args, workdir);
    cmd.stdin(Stdio::null());
    match cmd.output().await {
        Ok(out) => {
            let mut text = String::from_utf8_lossy(&out.stdout).to_string();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.trim().is_empty() {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(&err);
            }
            (out.status.success(), text.trim_end().to_string())
        }
        Err(e) => (false, format!("Không chạy được git: {e}")),
    }
}

async fn git(workdir: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = build_command("git", args, workdir);
    cmd.stdin(Stdio::null());
    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Không chạy được git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        Err(format!(
            "git {}: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

fn shell_invocation(cmd: &str) -> (&'static str, Vec<String>) {
    #[cfg(target_os = "windows")]
    {
        ("cmd", vec!["/c".into(), cmd.into()])
    }
    #[cfg(not(target_os = "windows"))]
    {
        // login shell để có PATH của người dùng (uv, make, pnpm, ...)
        ("/bin/zsh", vec!["-lc".into(), cmd.into()])
    }
}

/// `write`: cho Claude sửa file (Edit/Write, tự chấp nhận). Không cấp Bash: test do lệnh kiểm tra của app chạy.
fn claude_args_mode(opts: &RunOptions, session: &str, resume: bool, prompt: &str, write: bool) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-p".into(),
        "--tools".into(),
        if write { CLAUDE_WRITE_TOOLS } else { CLAUDE_TOOLS }.into(),
        "--strict-mcp-config".into(),
        "--disable-slash-commands".into(),
    ];
    if write {
        a.push("--permission-mode".into());
        a.push("acceptEdits".into());
    }
    let effort = opts.claude_effort.trim();
    if !effort.is_empty() {
        a.push("--effort".into());
        a.push(effort.into());
    }
    let model = opts.claude_model.trim();
    if !model.is_empty() {
        a.push("--model".into());
        a.push(model.into());
    }
    a.push(if resume { "--resume" } else { "--session-id" }.into());
    a.push(session.into());
    a.push(prompt.into());
    a
}

/// Cộng usage của mọi message assistant trong transcript Claude của session.
fn claude_usage(session: &str) -> TokenUsage {
    let mut t = TokenUsage::default();
    let Some(root) = dirs::home_dir().map(|h| h.join(".claude").join("projects")) else {
        return t;
    };
    let Ok(entries) = std::fs::read_dir(root) else {
        return t;
    };
    for dir in entries.flatten() {
        let file = dir.path().join(format!("{session}.jsonl"));
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        for line in text.lines() {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            if v.get("type").and_then(|x| x.as_str()) != Some("assistant") {
                continue;
            }
            if let Some(u) = v.pointer("/message/usage") {
                let g = |k: &str| u.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
                t.input += g("input_tokens") + g("cache_creation_input_tokens");
                t.cache_read += g("cache_read_input_tokens");
                t.output += g("output_tokens");
            }
        }
        break;
    }
    t
}

/// Lấy số sau dòng "tokens used" trong output Codex.
fn parse_codex_tokens(output: &str) -> Option<u64> {
    let mut lines = output.lines();
    let mut last = None;
    while let Some(l) = lines.next() {
        if l.trim().eq_ignore_ascii_case("tokens used") {
            if let Some(n) = lines.next() {
                let digits: String = n.chars().filter(|c| c.is_ascii_digit()).collect();
                if let Ok(v) = digits.parse() {
                    last = Some(v);
                }
            }
        }
    }
    last
}

fn parse_codex_session(output: &str) -> Option<String> {
    output.lines().find_map(|l| {
        l.trim()
            .strip_prefix("session id:")
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
    })
}

/// Chụp trạng thái working tree thành một tree object (dùng index tạm, không đụng index thật).
async fn snapshot_tree(workdir: &str) -> Option<String> {
    let idx = std::env::temp_dir().join(format!("qf-index-{}", uuid::Uuid::new_v4()));
    let run = |args: &'static [&'static str]| {
        let mut c = build_command("git", args, workdir);
        c.env("GIT_INDEX_FILE", &idx).stdin(Stdio::null());
        c
    };
    let ok = async {
        if !run(&["read-tree", "HEAD"]).output().await.ok()?.status.success() {
            return None;
        }
        if !run(&["add", "--all"]).output().await.ok()?.status.success() {
            return None;
        }
        let out = run(&["write-tree"]).output().await.ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
    .await;
    let _ = std::fs::remove_file(&idx);
    ok
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

fn plan_prompt(task: &str) -> String {
    format!(
        "Bạn là người lập kế hoạch kỹ thuật cho repo hiện tại. Đọc code liên quan (và AGENTS.md / CLAUDE.md nếu có) rồi lập kế hoạch triển khai ngắn gọn, cụ thể cho task bên dưới.\n\
Trả lời tiếng Việt, gồm:\n\
1. Cách tiếp cận (hoặc nguyên nhân gốc nếu là bug)\n\
2. Danh sách file cần sửa và thay đổi chính ở từng file\n\
3. Edge case cần xử lý\n\
4. Cách kiểm tra (lệnh test/lint cụ thể)\n\
KHÔNG sửa file nào.\n\n\
Task: {task}"
    )
}

const CODE_RULES: &str = "Quy tắc: tuân thủ AGENTS.md nếu có. KHÔNG commit, KHÔNG push — để mọi thay đổi trong working tree. \
Chỉ đọc những file cần cho task. \
Commit sẽ chạy pre-commit hook của repo (lint, format, detect-secrets): chuỗi mẫu trông giống secret trong test/docs phải tránh hoặc đánh dấu theo quy ước của repo. \
Mọi thay đổi hành vi phải có test tương ứng (thêm mới hoặc cập nhật test sẵn có), gồm cả trường hợp biên và trường hợp lỗi; \
sửa bug thì thêm test tái hiện bug. Chạy test/lint phù hợp nếu làm được. Cuối cùng tóm tắt ngắn (tối đa 5 dòng) những gì đã đổi, kể cả test đã thêm.";

/// Prompt ngắn khi nối tiếp phiên Codex cũ: Codex đã có ngữ cảnh, chỉ cần feedback.
fn code_followup_prompt(round: u8, feedback: &str) -> String {
    format!(
        "Vòng sửa thứ {round}. Thay đổi hiện tại của bạn chưa được duyệt. Sửa ĐÚNG các điểm dưới đây, giữ nguyên phần đã đúng. \
Vẫn KHÔNG commit/push. Tóm tắt ngắn khi xong.\n\n## Feedback cần xử lý\n{feedback}"
    )
}

fn code_prompt(task: &str, plan: &str, round: u8, feedback: &str) -> String {
    let rules = CODE_RULES;
    if round == 1 {
        if plan.trim().is_empty() {
            format!("Triển khai task sau trong repo này. Tự đọc code liên quan rồi làm.\n{rules}\n\n## Task\n{task}")
        } else {
            format!("Triển khai task sau trong repo này theo kế hoạch đã duyệt.\n{rules}\n\n## Task\n{task}\n\n## Kế hoạch\n{plan}")
        }
    } else {
        format!(
            "Đây là vòng sửa thứ {round}. Reviewer/kiểm tra tự động chưa duyệt thay đổi hiện có trong working tree. \
Sửa ĐÚNG các điểm trong feedback, giữ nguyên phần đã đúng.\n{rules}\n\n## Task\n{task}\n\n## Kế hoạch\n{plan}\n\n## Feedback cần xử lý\n{feedback}"
        )
    }
}

const REVIEW_PROMPT: &str = "Bạn là reviewer khó tính. Ngữ cảnh kèm theo chứa task, kế hoạch, kết quả kiểm tra và git diff (so với commit gốc) do agent code tạo. \
Bạn được đọc file trong repo để đối chiếu. Đánh giá: đã làm đúng và đủ task chưa, bug, regression, edge case, vi phạm AGENTS.md/CLAUDE.md, rủi ro bảo mật, \
và TEST: thay đổi hành vi mà không có test tương ứng (hoặc test không thực sự kiểm tra hành vi mới, thiếu trường hợp lỗi/biên quan trọng) thì phải trả CHANGES và nêu test cần thêm.\n\
ĐỊNH DẠNG BẮT BUỘC (tiếng Việt):\n\
Dòng 1: đúng một trong hai `VERDICT: LGTM` hoặc `VERDICT: CHANGES`.\n\
Nếu LGTM: dòng 2 là `COMMIT: <commit message ngắn kiểu Conventional Commits, tiếng Việt>`, sau đó tóm tắt 1-3 dòng.\n\
Nếu CHANGES: liệt kê từng vấn đề cần sửa (file, vị trí, cách sửa). Chỉ nêu vấn đề thật ảnh hưởng tính đúng đắn/an toàn/yêu cầu task, không nêu sở thích phong cách.\n\
Tiết kiệm: diff đã có đủ trong ngữ cảnh kèm theo; chỉ mở file khi thật sự cần thêm ngữ cảnh. Trả lời ngắn.";

const REVIEW_FOLLOWUP_PROMPT: &str = "Agent code đã sửa theo feedback trước của bạn. Ngữ cảnh kèm theo chứa kết quả kiểm tra và phần diff THAY ĐỔI kể từ vòng trước. \
Đánh giá lại TOÀN BỘ thay đổi (vòng trước + phần mới) và trả lời đúng ĐỊNH DẠNG BẮT BUỘC như lần trước (dòng 1 là VERDICT). Trả lời ngắn.";

fn parse_review(review: &str) -> (bool, Option<String>) {
    let mut verdict: Option<bool> = None;
    let mut commit: Option<String> = None;
    for raw in review.lines() {
        let line = raw.trim().trim_matches(|c| c == '*' || c == '`' || c == '#').trim();
        let upper = line.to_uppercase();
        if verdict.is_none() {
            if let Some(rest) = upper.strip_prefix("VERDICT:") {
                verdict = Some(rest.trim().starts_with("LGTM"));
                continue;
            }
        }
        if commit.is_none() && upper.starts_with("COMMIT:") {
            let msg = line[7..].trim().trim_matches('`').trim();
            if !msg.is_empty() {
                commit = Some(msg.to_string());
            }
        }
    }
    let ok = verdict.unwrap_or_else(|| {
        review
            .trim_start()
            .to_uppercase()
            .starts_with("LGTM")
    });
    (ok, commit)
}

fn fallback_commit_message(task: &str) -> String {
    let first = task.lines().next().unwrap_or("").trim();
    let short: String = first.chars().take(64).collect();
    format!("chore(qf): {short}")
}

fn valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
}

// ---------------------------------------------------------------------------
// Lệnh Tauri
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn run_dual_ai(
    workdir: String,
    task: String,
    options: Option<RunOptions>,
    plan_item: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    if !Path::new(&workdir).is_dir() {
        return Err(format!("Thư mục không tồn tại: {workdir}"));
    }
    let mut opts = options.unwrap_or_default();
    let project = load_project_config(&workdir)?;
    if let Some(c) = &project {
        opts.apply(c);
    }
    let mut task = task.trim().to_string();
    let mut item: Option<PlanItem> = None;
    if let Some(id) = plan_item.as_deref() {
        let found = project
            .as_ref()
            .and_then(|c| c.plan.iter().find(|p| p.id == id))
            .cloned()
            .ok_or_else(|| format!("Không thấy task '{id}' trong {PROJECT_CONFIG_FILE}"))?;
        task = found.task.trim().to_string();
        if let Some(v) = found.use_plan {
            opts.use_plan = v;
        }
        if let Some(v) = found.max_rounds {
            opts.max_rounds = v;
        }
        opts.set_roles(&found.planner, &found.coder, &found.reviewer);
        item = Some(found);
    }
    if task.is_empty() {
        return Err("Chưa nhập task".into());
    }
    opts.max_rounds = opts.max_rounds.clamp(1, 20);
    let planner = Agent::parse(&opts.planner)?;
    let coder = Agent::parse(&opts.coder)?;
    let reviewer = Agent::parse(&opts.reviewer)?;
    opts.push_branch = opts.push_branch.trim().to_string();
    if opts.auto_push && !valid_branch(&opts.push_branch) {
        return Err(format!("Tên nhánh push không hợp lệ: '{}'", opts.push_branch));
    }

    let state = app.state::<crate::AppState>();
    if state.orchestrator_running.swap(true, Ordering::SeqCst) {
        return Err("Đang có một phiên Dual-AI chạy".into());
    }
    let cancel = &state.orchestrator_cancel;
    cancel.store(false, Ordering::SeqCst);

    let mut ui = Ui::new(
        &app,
        OrchestratorState {
            id: chrono::Local::now().format("%Y%m%d-%H%M%S").to_string(),
            running: true,
            phase: "preflight".into(),
            outcome: "running".into(),
            task,
            workdir,
            push_branch: opts.push_branch.clone(),
            verify_cmd: opts.verify_cmd.trim().to_string(),
            use_plan: opts.use_plan,
            planner: planner.id().into(),
            coder: coder.id().into(),
            reviewer: reviewer.id().into(),
            protected_paths: project.as_ref().map(|c| c.protected_paths.clone()).unwrap_or_default(),
            project_config: project.is_some(),
            plan_item_id: item.as_ref().map(|i| i.id.clone()),
            plan_item_title: item.as_ref().map(|i| i.title.clone()),
            max_rounds: opts.max_rounds,
            started_at: now(),
            ..Default::default()
        },
    );
    ui.emit();

    let roles = Roles { planner, coder, reviewer };
    let result = execute(&mut ui, &opts, roles, cancel).await;

    if let Err(e) = &result {
        let cancelled = e == CANCELLED;
        ui.s.phase = if cancelled { "cancelled" } else { "error" }.into();
        ui.s.outcome = ui.s.phase.clone();
        ui.s.error = Some(e.clone());
    }
    ui.s.running = false;
    ui.s.finished_at = Some(now());
    ui.emit();
    save_run(&app, &ui.s);
    notify_finished(&app, &ui.s);

    state.orchestrator_running.store(false, Ordering::SeqCst);
    crate::refresh_and_emit(&app, true).await;
    result.map(|_| ())
}

#[tauri::command]
pub fn cancel_dual_ai(app: AppHandle) {
    app.state::<crate::AppState>()
        .orchestrator_cancel
        .store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn get_current_run(app: AppHandle) -> OrchestratorState {
    app.state::<crate::AppState>()
        .current_run
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| OrchestratorState::idle())
}

fn runs_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("runs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn save_run(app: &AppHandle, s: &OrchestratorState) {
    if let Some(dir) = runs_dir(app) {
        if let Ok(json) = serde_json::to_vec(s) {
            let _ = std::fs::write(dir.join(format!("{}.json", s.id)), json);
        }
    }
}

#[tauri::command]
pub fn list_runs(app: AppHandle) -> Vec<RunSummary> {
    let Some(dir) = runs_dir(&app) else {
        return Vec::new();
    };
    let mut out: Vec<RunSummary> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| std::fs::read(e.path()).ok())
        .filter_map(|b| serde_json::from_slice::<OrchestratorState>(&b).ok())
        .map(|s| RunSummary {
            id: s.id,
            task: s.task,
            workdir: s.workdir,
            outcome: s.outcome,
            rounds: s.rounds.len(),
            commit_sha: s.commit_sha,
            plan_item_id: s.plan_item_id,
            started_at: s.started_at,
            finished_at: s.finished_at,
        })
        .collect();
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    out.truncate(200);
    out
}

#[tauri::command]
pub fn get_run(id: String, app: AppHandle) -> Result<OrchestratorState, String> {
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("id không hợp lệ".into());
    }
    let dir = runs_dir(&app).ok_or("Không mở được thư mục lịch sử")?;
    let bytes = std::fs::read(dir.join(format!("{id}.json"))).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_run(id: String, app: AppHandle) -> Result<(), String> {
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("id không hợp lệ".into());
    }
    let dir = runs_dir(&app).ok_or("Không mở được thư mục lịch sử")?;
    std::fs::remove_file(dir.join(format!("{id}.json"))).map_err(|e| e.to_string())
}

fn notify_finished(app: &AppHandle, s: &OrchestratorState) {
    let (title, body) = match s.outcome.as_str() {
        "pushed" => (
            "Đã push ✅".to_string(),
            format!(
                "Claude duyệt sau {} vòng — đã push {} lên {}",
                s.rounds.len(),
                s.commit_sha.as_deref().map(|x| &x[..x.len().min(7)]).unwrap_or("?"),
                s.push_branch
            ),
        ),
        "committed" | "approved" => (
            "Claude đã duyệt".to_string(),
            format!("Sau {} vòng. {}", s.rounds.len(), s.error.clone().unwrap_or_default()),
        ),
        "needs_attention" => (
            "Cần bạn xem".to_string(),
            s.error.clone().unwrap_or_else(|| "Phiên dừng mà chưa được duyệt".into()),
        ),
        "cancelled" => ("Đã huỷ".to_string(), String::new()),
        _ => (
            "Dual-AI lỗi".to_string(),
            s.error.clone().unwrap_or_default(),
        ),
    };
    let body: String = body.chars().take(220).collect();
    let _ = app.notification().builder().title(title).body(body).show();
}

// ---------------------------------------------------------------------------
// Luồng chính
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct Roles {
    planner: Agent,
    coder: Agent,
    reviewer: Agent,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Slot {
    Plan,
    Code,
    Review,
}

struct AgentOut {
    ok: bool,
    /// Câu trả lời cuối (Claude: stdout; Codex: --output-last-message)
    text: String,
    detail: String,
    tokens: TokenUsage,
    session: Option<String>,
}

fn slot_buf<'b>(ui: &'b mut Ui<'_>, slot: Slot) -> &'b mut String {
    match slot {
        Slot::Plan => &mut ui.s.plan_output,
        Slot::Code => &mut ui.cur().code_output,
        Slot::Review => &mut ui.cur().review_output,
    }
}

/// Chạy một agent cho một vai. Plan/review chỉ đọc, code được ghi trong workspace.
/// `resume`: nối tiếp phiên cũ của chính agent đó. `context` gửi kèm (Claude qua stdin, Codex nối vào prompt).
#[allow(clippy::too_many_arguments)]
async fn run_agent(
    ui: &mut Ui<'_>,
    opts: &RunOptions,
    who: Agent,
    slot: Slot,
    resume: Option<String>,
    prompt: &str,
    context: Option<String>,
    cancel: &AtomicBool,
) -> Result<AgentOut, String> {
    let wd = ui.s.workdir.clone();
    let write = slot == Slot::Code;
    match who {
        Agent::Claude => {
            let (sid, resumed) = match resume {
                Some(s) => (s, true),
                None => (uuid::Uuid::new_v4().to_string(), false),
            };
            let before = if resumed { claude_usage(&sid) } else { TokenUsage::default() };
            let args = claude_args_mode(opts, &sid, resumed, prompt, write);
            let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            let out = run_streaming("claude", &arg_refs, &wd, context, cancel, |is_err, line| {
                if !is_err {
                    push_line(slot_buf(ui, slot), line);
                    ui.tick();
                }
            })
            .await?;
            Ok(AgentOut {
                ok: out.ok,
                text: out.stdout.clone(),
                detail: out.detail(),
                tokens: claude_usage(&sid).minus(before),
                session: Some(sid),
            })
        }
        Agent::Codex => {
            let sandbox = if write { "workspace-write" } else { "read-only" };
            let last_file = std::env::temp_dir().join(format!("quotaflow-codex-{}.txt", uuid::Uuid::new_v4()));
            let last = last_file.to_string_lossy().to_string();
            let full_prompt = match &context {
                Some(c) => format!("{prompt}\n\n{c}"),
                None => prompt.to_string(),
            };
            let mut args: Vec<String> = vec!["exec".into()];
            match &resume {
                Some(sid) => {
                    args.extend([
                        "resume".into(),
                        "-c".into(),
                        format!("sandbox_mode=\"{sandbox}\""),
                        "-o".into(),
                        last.clone(),
                        sid.clone(),
                    ]);
                }
                None => {
                    args.extend(["--sandbox".into(), sandbox.into(), "-o".into(), last.clone()]);
                }
            }
            args.push(full_prompt);
            let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            // Đọc token/session ngay trên luồng (log có thể bị cắt khi quá dài).
            let mut next_is_tokens = false;
            let mut tokens: Option<u64> = None;
            let mut session_seen: Option<String> = None;
            let out = run_streaming("codex", &arg_refs, &wd, None, cancel, |_, line| {
                if next_is_tokens {
                    next_is_tokens = false;
                    if let Some(v) = parse_codex_tokens(&format!("tokens used\n{line}")) {
                        tokens = Some(v);
                    }
                } else if line.trim().eq_ignore_ascii_case("tokens used") {
                    next_is_tokens = true;
                } else if session_seen.is_none() {
                    session_seen = parse_codex_session(line);
                }
                if slot == Slot::Code {
                    push_line(slot_buf(ui, slot), line);
                    ui.tick();
                }
            })
            .await?;
            let text = std::fs::read_to_string(&last_file).unwrap_or_default();
            let _ = std::fs::remove_file(&last_file);
            if slot != Slot::Code {
                // Plan/review: chỉ hiện câu trả lời cuối, không hiện log thao tác.
                let buf = slot_buf(ui, slot);
                buf.clear();
                push_line(buf, text.trim());
                ui.emit();
            }
            Ok(AgentOut {
                ok: out.ok,
                text,
                detail: format!("(exit {:?}) {}", out.code, out.detail()),
                tokens: TokenUsage {
                    input: tokens.unwrap_or(0),
                    ..Default::default()
                },
                session: session_seen.or(resume),
            })
        }
    }
}

async fn execute(ui: &mut Ui<'_>, opts: &RunOptions, roles: Roles, cancel: &AtomicBool) -> Result<(), String> {
    let wd = ui.s.workdir.clone();
    let task = ui.s.task.clone();

    // --- Kiểm tra trước khi chạy ---
    git(&wd, &["rev-parse", "--is-inside-work-tree"])
        .await
        .map_err(|_| format!("{wd} không phải git repo"))?;
    let dirty = git(&wd, &["status", "--porcelain"]).await?;
    if !dirty.trim().is_empty() {
        return Err(
            "Working tree đang có thay đổi chưa commit. Hãy commit hoặc stash trước, để diff và commit chỉ chứa thay đổi của agent."
                .into(),
        );
    }
    ui.s.base_sha = git(&wd, &["rev-parse", "HEAD"]).await?;
    ui.s.branch = git(&wd, &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
    let base = ui.s.base_sha.clone();

    // --- Plan (chỉ đọc) — tuỳ chọn ---
    let mut plan = String::new();
    if opts.use_plan {
        ui.set_phase("plan");
        let out = run_agent(ui, opts, roles.planner, Slot::Plan, None, &plan_prompt(&task), None, cancel).await?;
        ui.s.plan_tokens = Some(out.tokens);
        if !out.ok {
            return Err(format!("{} (plan) lỗi: {}", roles.planner.name(), out.detail));
        }
        plan = if out.text.trim().is_empty() {
            ui.s.plan_output.clone()
        } else {
            out.text
        };
        ui.s.plan_output = plan.clone();
        ui.emit();
    }

    // --- Vòng code → kiểm tra → review ---
    let mut feedback = String::new();
    let mut code_session: Option<String> = None;
    let mut review_session: Option<String> = None;
    let mut prev_tree: Option<String> = None;

    for r in 1..=ui.s.max_rounds {
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        ui.s.round = r;
        ui.s.rounds.push(RoundState {
            index: r,
            status: "code".into(),
            started_at: now(),
            ..Default::default()
        });
        ui.set_phase("code");

        // Code (chỉ ghi trong workspace). Vòng sau nối tiếp phiên cũ.
        let resume = code_session.clone().filter(|_| r > 1);
        let prompt = if resume.is_some() {
            code_followup_prompt(r, &feedback)
        } else {
            code_prompt(&task, &plan, r, &feedback)
        };
        ui.cur().resumed = resume.is_some();
        let out = run_agent(ui, opts, roles.coder, Slot::Code, resume.clone(), &prompt, None, cancel).await?;
        if !out.ok && resume.is_some() {
            return Err(format!("{} (code, nối phiên) lỗi: {}", roles.coder.name(), out.detail));
        }
        if !out.ok {
            return Err(format!("{} (code) lỗi: {}", roles.coder.name(), out.detail));
        }
        ui.cur().code_tokens = Some(out.tokens.input + out.tokens.output).filter(|v| *v > 0);
        if code_session.is_none() {
            code_session = out.session;
        }

        // Thu diff so với commit gốc (tính cả file mới)
        let _ = git_raw(&wd, &["add", "--intent-to-add", "--all"]).await;
        let diff = git(&wd, &["diff", &base]).await.unwrap_or_default();
        let files: Vec<String> = git(&wd, &["diff", "--name-status", &base])
            .await
            .unwrap_or_default()
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let stat = git(&wd, &["diff", "--shortstat", &base]).await.unwrap_or_default();
        let tree = snapshot_tree(&wd).await;
        ui.s.diff_output = truncate_bytes(&diff, MAX_LOG_BYTES);
        ui.s.changed_files = files.clone();
        {
            let cur = ui.cur();
            cur.changed_files = files.clone();
            cur.diff_stat = stat.trim().to_string();
        }

        let hits = protected_hits(&files, &ui.s.protected_paths);
        if !hits.is_empty() {
            let cur = ui.cur();
            cur.status = "protected".into();
            cur.finished_at = Some(now());
            ui.s.phase = "needs_attention".into();
            ui.s.outcome = "needs_attention".into();
            ui.s.error = Some(format!(
                "{} đã sửa file được bảo vệ ({}), cần bạn duyệt. Không review/commit tự động; thay đổi vẫn nằm trong working tree.",
                roles.coder.name(),
                hits.join(", ")
            ));
            ui.emit();
            return Ok(());
        }

        if diff.trim().is_empty() {
            let cur = ui.cur();
            cur.status = "no_changes".into();
            cur.finished_at = Some(now());
            ui.s.phase = "needs_attention".into();
            ui.s.outcome = "needs_attention".into();
            ui.s.error = Some(format!("{} không tạo ra thay đổi nào. Xem output vòng này để biết lý do.", roles.coder.name()));
            ui.emit();
            return Ok(());
        }

        // Kiểm tra tự động (tuỳ chọn) — lỗi thì gửi thẳng cho bên code, không tốn lượt review
        let mut verify_note = "Không cấu hình lệnh kiểm tra.".to_string();
        if !ui.s.verify_cmd.is_empty() {
            let vcmd = ui.s.verify_cmd.clone();
            ui.cur().status = "verify".into();
            ui.set_phase("verify");
            let (prog, args) = shell_invocation(&vcmd);
            let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            let out = run_streaming(prog, &arg_refs, &wd, None, cancel, |_, line| {
                push_line(&mut ui.cur().verify_output, line);
                ui.tick();
            })
            .await?;
            if !out.ok {
                let log = ui.cur().verify_output.clone();
                feedback = format!(
                    "Lệnh kiểm tra `{vcmd}` THẤT BẠI (exit {:?}). Sửa cho lệnh này pass. Đuôi output:\n```\n{}\n```",
                    out.code,
                    tail_lines(&log, 80)
                );
                let cur = ui.cur();
                cur.status = "verify_failed".into();
                cur.finished_at = Some(now());
                ui.emit();
                continue;
            }
            verify_note = format!("Lệnh kiểm tra `{vcmd}` PASS.");
        }

        // Review (chỉ đọc). Vòng sau nối tiếp phiên review cũ và chỉ gửi phần diff mới.
        ui.cur().status = "review".into();
        ui.set_phase("review");
        let incremental = match (&review_session, &prev_tree, &tree) {
            (Some(_), Some(prev), Some(cur)) => git(&wd, &["diff", prev, cur]).await.ok(),
            _ => None,
        };
        let mut review: Option<AgentOut> = None;

        if let (Some(sid), Some(inc)) = (review_session.clone(), incremental) {
            let context = format!(
                "# Kiểm tra tự động\n{verify_note}\n\n# Vòng\n{r}/{max}\n\n# File thay đổi tổng (so với gốc)\n{files}\n\n# Diff mới kể từ vòng trước\n```diff\n{inc}\n```\n",
                max = ui.s.max_rounds,
                files = files.join("\n"),
                inc = truncate_bytes(&inc, MAX_DIFF_BYTES),
            );
            let out = run_agent(ui, opts, roles.reviewer, Slot::Review, Some(sid), REVIEW_FOLLOWUP_PROMPT, Some(context), cancel).await?;
            if out.ok {
                ui.cur().resumed = true;
                review = Some(out);
            } else {
                // không resume được: làm lại review đầy đủ ở phiên mới
                ui.cur().review_output.clear();
            }
        }

        if review.is_none() {
            let plan_section = if plan.trim().is_empty() {
                String::new()
            } else {
                format!("# Kế hoạch đã duyệt\n{plan}\n\n")
            };
            let context = format!(
                "# Task\n{task}\n\n{plan_section}# Kiểm tra tự động\n{verify_note}\n\n# Vòng\n{r}/{max}\n\n\
# File thay đổi (so với {base_short})\n{files}\n\n# Git diff\n```diff\n{diff}\n```\n",
                max = ui.s.max_rounds,
                base_short = &base[..base.len().min(7)],
                files = files.join("\n"),
                diff = truncate_bytes(&diff, MAX_DIFF_BYTES),
            );
            let out = run_agent(ui, opts, roles.reviewer, Slot::Review, None, REVIEW_PROMPT, Some(context), cancel).await?;
            if !out.ok {
                return Err(format!("{} (review) lỗi: {}", roles.reviewer.name(), out.detail));
            }
            review_session = out.session.clone();
            review = Some(out);
        }

        let review = review.expect("review set");
        let review_text = if review.text.trim().is_empty() {
            ui.cur().review_output.clone()
        } else {
            review.text
        };
        let usage = review.tokens;
        prev_tree = tree;
        let (lgtm, commit_msg) = parse_review(&review_text);
        {
            let cur = ui.cur();
            cur.review_output = review_text.clone();
            cur.review_tokens = Some(usage);
            cur.status = if lgtm { "lgtm" } else { "changes" }.into();
            cur.finished_at = Some(now());
        }
        ui.emit();

        if lgtm {
            ui.s.commit_message = Some(commit_msg.unwrap_or_else(|| fallback_commit_message(&task)));
            let last = r == ui.s.max_rounds;
            match finalize(ui, opts, cancel, last).await? {
                Finalize::Done => return Ok(()),
                Finalize::HookFailed(fb) => {
                    ui.cur().status = "hook_failed".into();
                    ui.s.commit_message = None;
                    ui.s.phase = "code".into();
                    ui.emit();
                    feedback = fb;
                    continue;
                }
            }
        }
        feedback = review_text;
    }

    ui.s.phase = "needs_attention".into();
    ui.s.outcome = "needs_attention".into();
    ui.s.error = Some(format!(
        "Đã chạy {} vòng (giới hạn an toàn) mà reviewer chưa duyệt. Thay đổi vẫn nằm trong working tree để bạn xem.",
        ui.s.max_rounds
    ));
    ui.emit();
    Ok(())
}


/// Kết quả bước commit/push: xong, hoặc hook commit chặn -> trả log để Codex sửa ở vòng sau.
enum Finalize {
    Done,
    HookFailed(String),
}

async fn finalize(ui: &mut Ui<'_>, opts: &RunOptions, cancel: &AtomicBool, last_round: bool) -> Result<Finalize, String> {
    let wd = ui.s.workdir.clone();
    if !opts.auto_commit {
        ui.s.phase = "done".into();
        ui.s.outcome = "approved".into();
        ui.emit();
        return Ok(Finalize::Done);
    }

    ui.set_phase("commit");
    let msg = ui.s.commit_message.clone().unwrap_or_default();
    let (_, staged) = {
        let _ = git_raw(&wd, &["add", "--all"]).await;
        git_raw(&wd, &["diff", "--cached", "--name-only"]).await
    };
    if !staged.trim().is_empty() {
        let (mut ok, mut log) = git_raw(&wd, &["commit", "-m", &msg]).await;
        if !ok {
            // pre-commit hook có thể tự sửa file (format...) rồi báo lỗi: thêm lại và thử một lần nữa
            let _ = git_raw(&wd, &["add", "--all"]).await;
            let (ok2, log2) = git_raw(&wd, &["commit", "-m", &msg]).await;
            ok = ok2;
            log = format!("{log}\n--- thử lại ---\n{log2}");
        }
        push_line(&mut ui.s.push_output, &log);
        if !ok && !last_round {
            // Bỏ stage, giữ nguyên working tree; log hook thành feedback cho Codex.
            let _ = git_raw(&wd, &["reset", "--quiet"]).await;
            return Ok(Finalize::HookFailed(format!(
                "Reviewer đã duyệt nhưng `git commit` bị pre-commit hook của repo chặn. Sửa để hook pass \
(vd: chuỗi giống secret trong test/docs thì thêm `# pragma: allowlist secret` hoặc đổi giá trị mẫu; lỗi lint/format thì sửa theo). \
Không đổi logic đã được duyệt. Log hook:\n```\n{}\n```",
                tail_lines(&log, 60)
            )));
        }
        if !ok {
            ui.s.phase = "needs_attention".into();
            ui.s.outcome = "needs_attention".into();
            ui.s.error = Some("Claude đã duyệt nhưng commit thất bại (xem log commit/push). Thay đổi vẫn ở working tree.".into());
            ui.emit();
            return Ok(Finalize::Done);
        }
    }
    ui.s.commit_sha = git(&wd, &["rev-parse", "HEAD"]).await.ok();
    ui.emit();

    if !opts.auto_push {
        ui.s.phase = "done".into();
        ui.s.outcome = "committed".into();
        ui.emit();
        return Ok(Finalize::Done);
    }

    ui.set_phase("push");
    let refspec = format!("HEAD:refs/heads/{}", opts.push_branch);
    let out = run_streaming("git", &["push", "origin", &refspec], &wd, None, cancel, |_, line| {
        push_line(&mut ui.s.push_output, line);
        ui.tick();
    })
    .await?;
    if !out.ok {
        ui.s.phase = "needs_attention".into();
        ui.s.outcome = "committed".into();
        ui.s.error = Some(format!(
            "Đã commit nhưng push lên {} thất bại: {}",
            opts.push_branch,
            out.detail()
        ));
        ui.emit();
        return Ok(Finalize::Done);
    }
    ui.s.phase = "done".into();
    ui.s.outcome = "pushed".into();
    ui.emit();
    Ok(Finalize::Done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lgtm_with_commit() {
        let (ok, msg) = parse_review("VERDICT: LGTM\nCOMMIT: docs(readme): thêm mục agent\nỔn.");
        assert!(ok);
        assert_eq!(msg.as_deref(), Some("docs(readme): thêm mục agent"));
    }

    #[test]
    fn parse_changes() {
        let (ok, msg) = parse_review("**VERDICT: CHANGES**\n1. Thiếu test");
        assert!(!ok);
        assert!(msg.is_none());
    }

    #[test]
    fn parse_markdown_wrapped_verdict() {
        let (ok, _) = parse_review("`VERDICT: LGTM`\n`COMMIT: fix: x`");
        assert!(ok);
    }

    #[test]
    fn fallback_plain_lgtm() {
        assert!(parse_review("LGTM, không có vấn đề").0);
        assert!(!parse_review("Có 2 lỗi cần sửa. Không LGTM").0);
    }

    #[test]
    fn branch_validation() {
        assert!(valid_branch("main"));
        assert!(valid_branch("qf/thu-nghiem"));
        assert!(!valid_branch("-f"));
        assert!(!valid_branch("a b"));
        assert!(!valid_branch("a..b"));
        assert!(!valid_branch(""));
    }

    #[test]
    fn codex_output_parsing() {
        let out = "OpenAI Codex v0.177.4\nsession id: 01a2-xyz\n...\ntokens used\n26,428\n";
        assert_eq!(parse_codex_tokens(out), Some(26428));
        assert_eq!(parse_codex_session(out).as_deref(), Some("01a2-xyz"));
        assert_eq!(parse_codex_tokens("không có"), None);
    }

    #[test]
    fn protected_paths_match() {
        let files = vec![
            "M\trcagent/prompts.py".to_string(),
            "A\tdocs/x.md".to_string(),
            "R100\tlog/a.txt\tlogs2/a.txt".to_string(),
        ];
        let prot = vec!["rcagent/prompts.py".to_string(), "log/".to_string(), ".env".to_string()];
        assert_eq!(protected_hits(&files, &prot), vec!["rcagent/prompts.py", "log/a.txt"]);
        assert!(protected_hits(&["M\trcagent/prompts_v2.py".to_string()], &prot).is_empty());
        assert!(protected_hits(&["M\t.env.example".to_string()], &prot).is_empty());
    }

    #[test]
    fn project_config_overrides() {
        let c: ProjectConfig = serde_json::from_str(r#"{"verifyCmd":"make test","maxRounds":5,"protectedPaths":["a"]}"#).unwrap();
        let mut o = RunOptions::default();
        o.apply(&c);
        assert_eq!(o.verify_cmd, "make test");
        assert_eq!(o.max_rounds, 5);
        assert_eq!(o.push_branch, "main");
    }

    #[test]
    fn usage_delta() {
        let a = TokenUsage { input: 10, cache_read: 5, output: 3 };
        let b = TokenUsage { input: 25, cache_read: 9, output: 4 };
        assert_eq!(b.minus(a), TokenUsage { input: 15, cache_read: 4, output: 1 });
    }

    #[test]
    fn truncate_is_char_safe() {
        let s = "ệệệệ";
        let t = truncate_bytes(s, 4);
        assert!(t.starts_with("ệ"));
    }
}
