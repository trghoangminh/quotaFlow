import { RefreshCw } from "lucide-react";
import { QuotaSnapshot } from "../types/quota";
import { ProviderCard } from "../components/ProviderCard";
import { PageHeader } from "../components/PageHeader";

export function QuotasView({
  snapshots,
  loading,
  refreshing,
  onRefresh,
}: {
  snapshots: QuotaSnapshot[];
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const last = snapshots.length ? Math.max(...snapshots.map((s) => s.updatedAt)) : 0;
  return (
    <>
      <PageHeader
        title="Quota"
        subtitle={last ? `Cập nhật lúc ${new Date(last * 1000).toLocaleTimeString("vi-VN")} · tự làm mới mỗi 3 phút` : "Đang tải…"}
        actions={
          <button
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-3 py-1.5 text-[12px] font-medium text-zinc-300 ring-1 ring-white/[0.08] hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} /> Làm mới
          </button>
        }
      />
      <div className="flex-1 overflow-y-auto p-6">
        {loading ? (
          <div className="grid max-w-4xl grid-cols-2 gap-4">
            {[0, 1].map((i) => (
              <div key={i} className="h-48 animate-pulse rounded-xl bg-white/[0.03] ring-1 ring-white/[0.05]" />
            ))}
          </div>
        ) : (
          <div className="grid max-w-4xl grid-cols-2 gap-4">
            {snapshots.map((s, i) => (
              <ProviderCard key={s.provider} snapshot={s} index={i} />
            ))}
          </div>
        )}
        <p className="mt-6 max-w-4xl text-[12px] leading-relaxed text-zinc-500">
          Mỗi phiên tốn 1 lượt Codex + 1 lượt Claude review cho mỗi vòng (thêm 1 lượt Claude nếu bật lập kế hoạch). Số token từng bước hiện ở trang Pipeline.
          Khi quota 5 giờ còn dưới 15%, app sẽ gửi thông báo.
        </p>
      </div>
    </>
  );
}
