import Link from "next/link";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "@/components/ui";

export type SectionTab = { key: string; label: string; icon: LucideIcon; note?: ReactNode; alert?: boolean };

/**
 * Tab của phần "Đào sâu": mỗi tab là một link giữ nguyên bộ lọc (tham số `sec` trên URL),
 * nên gửi link là người nhận mở đúng tab đó.
 */
export function SectionTabs({ title, note, tabs, active, hrefFor, children }: { title: ReactNode; note?: ReactNode; tabs: SectionTab[]; active: string; hrefFor: (key: string) => string; children: ReactNode }) {
  return (
    <section id="dao-sau" className="grid scroll-mt-6 gap-3">
      <div>
        <h2 className="font-display text-[16px] font-semibold text-white">{title}</h2>
        {note && <p className="mt-0.5 text-[12px] text-pf-muted">{note}</p>}
      </div>
      <div className="rounded-[20px] border border-pf-border bg-pf-card/50">
        <nav className="pf-scroll flex gap-1 overflow-x-auto border-b border-pf-border px-2 pt-2">
          {tabs.map((t) => {
            const on = t.key === active;
            const Icon = t.icon;
            return (
              <Link
                key={t.key}
                href={hrefFor(t.key)}
                scroll={false}
                className={cx(
                  "-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1.5 text-[12.5px] font-semibold transition-colors",
                  on ? "border-pf-primary-hi text-white" : "border-transparent text-pf-muted hover:text-white",
                )}
              >
                <Icon size={14} strokeWidth={1.75} />
                {t.label}
                {t.note != null && <span className={cx("font-normal", t.alert ? "text-pf-danger" : "text-pf-faint")}>{t.note}</span>}
              </Link>
            );
          })}
        </nav>
        <div className="p-4">{children}</div>
      </div>
    </section>
  );
}
