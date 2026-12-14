import { ReactNode } from "react";
import { Settings } from "../lib/settings";
import { PageHeader } from "../components/PageHeader";

function Row({ title, desc, children }: { title: string; desc: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-8 border-t border-white/[0.05] py-4 first:border-t-0">
      <div className="max-w-md">
        <div className="text-[13px] font-medium text-zinc-100">{title}</div>
        <div className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">{desc}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-10 rounded-full transition ${on ? "bg-indigo-500" : "bg-white/[0.12]"} disabled:opacity-40`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

const input =
  "rounded-lg bg-white/[0.04] px-3 py-1.5 text-[13px] text-zinc-100 ring-1 ring-white/[0.1] placeholder:text-zinc-600 focus:outline-none focus:ring-indigo-400/50";

export function SettingsView({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => void }) {
  return (
    <>
      <PageHeader title="Cài đặt" subtitle="Áp dụng cho phiên Dual-AI tiếp theo" />
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl rounded-xl bg-[#0E1016] px-5 ring-1 ring-white/[0.06]">
          <Row
            title="Phân vai"
            desc="Chọn ai lập plan, ai viết code, ai review. Mặc định Claude plan/review, Codex code. Đổi khi một bên hết quota hoặc muốn góc nhìn khác. Bên review luôn chỉ đọc; Claude khi code chỉ có Read/Grep/Glob/Edit/Write (không có Bash), Codex chạy trong sandbox workspace-write. .quotaflow.json (planner/coder/reviewer) có thể ghi đè, cả cho từng task."
          >
            <div className="flex gap-2">
              {(["planner", "coder", "reviewer"] as const).map((role) => (
                <label key={role} className="flex flex-col gap-1 text-[10.5px] text-zinc-500">
                  {role === "planner" ? "Plan" : role === "coder" ? "Code" : "Review"}
                  <select
                    value={settings[role]}
                    onChange={(e) => update({ [role]: e.target.value as "claude" | "codex" })}
                    className={`${input} w-24`}
                  >
                    <option value="claude">Claude</option>
                    <option value="codex">Codex</option>
                  </select>
                </label>
              ))}
            </div>
          </Row>
          <Row
            title="Giới hạn an toàn số vòng"
            desc="Vòng code → review lặp đến khi reviewer trả LGTM. Giới hạn này chỉ để dừng lại nếu hai bên mãi không thống nhất, tránh đốt hết quota."
          >
            <input
              type="number"
              min={1}
              max={20}
              value={settings.maxRounds}
              onChange={(e) => update({ maxRounds: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })}
              className={`${input} w-20 text-center`}
            />
          </Row>
          <Row
            title="Lập kế hoạch trước"
            desc="Tắt để tiết kiệm: bên code tự đọc repo và làm, bên review chỉ review. Nên bật cho task lớn hoặc mơ hồ."
          >
            <Toggle on={settings.usePlan} onChange={(v) => update({ usePlan: v })} />
          </Row>
          <Row
            title="Mức suy nghĩ của Claude"
            desc="Effort thấp hơn = ít token hơn. medium đủ cho review thông thường; high cho thay đổi phức tạp."
          >
            <select
              value={settings.claudeEffort}
              onChange={(e) => update({ claudeEffort: e.target.value })}
              className={`${input} w-32`}
            >
              <option value="">Mặc định</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </Row>
          <Row title="Model Claude" desc="Để trống = mặc định của gói. Ví dụ: sonnet (rẻ hơn), opus (kỹ hơn), haiku (rẻ nhất).">
            <input
              value={settings.claudeModel}
              onChange={(e) => update({ claudeModel: e.target.value.trim() })}
              placeholder="mặc định"
              className={`${input} w-40 font-mono`}
            />
          </Row>
          <Row
            title="Lệnh kiểm tra sau mỗi lượt code"
            desc={
              <>
                Chạy trong login shell tại thư mục repo. Nếu lỗi, output được gửi thẳng cho Codex sửa (không tốn lượt Claude). Ví dụ RCAgent:{" "}
                <code className="text-zinc-300">make lint test</code>. Để trống nếu không cần.
              </>
            }
          >
            <input
              value={settings.verifyCmd}
              onChange={(e) => update({ verifyCmd: e.target.value })}
              placeholder="make lint test"
              className={`${input} w-64 font-mono`}
            />
          </Row>
          <Row title="Tự commit khi Claude duyệt" desc="Commit toàn bộ thay đổi với message do Claude đề xuất (Conventional Commits, tiếng Việt).">
            <Toggle on={settings.autoCommit} onChange={(v) => update({ autoCommit: v })} />
          </Row>
          <Row
            title="Tự push"
            desc={
              <>
                Push commit lên <code className="text-zinc-300">origin/{settings.pushBranch || "?"}</code> (git push origin HEAD:{settings.pushBranch}). Nếu push
                bị từ chối, commit vẫn giữ ở máy và app báo cần bạn xem.
              </>
            }
          >
            <Toggle on={settings.autoCommit && settings.autoPush} disabled={!settings.autoCommit} onChange={(v) => update({ autoPush: v })} />
          </Row>
          <Row title="Nhánh đích khi push" desc="Mặc định main.">
            <input
              value={settings.pushBranch}
              onChange={(e) => update({ pushBranch: e.target.value.trim() })}
              placeholder="main"
              className={`${input} w-40 font-mono`}
            />
          </Row>
        </div>

        <div className="mt-6 max-w-3xl space-y-2 text-[12px] leading-relaxed text-zinc-500">
          <p>
            <b className="text-zinc-300">An toàn & tiết kiệm:</b> Claude chỉ có tool Read/Grep/Glob (không sửa được file), không nạp MCP và skill — giảm ~75% token nền mỗi lượt. Từ vòng 2, Codex và Claude nối tiếp phiên cũ nên không đọc lại repo, Claude chỉ nhận phần diff mới. Codex chạy{" "}
            <code>--sandbox workspace-write</code>: chỉ ghi trong repo, không có mạng. Repo phải sạch (không có thay đổi chưa commit) trước khi chạy.
          </p>
          <p>
            Luật riêng của từng dự án đặt trong <code>AGENTS.md</code> và <code>CLAUDE.md</code> ở gốc repo — cả hai agent đều tự đọc.
          </p>
        </div>
      </div>
    </>
  );
}
