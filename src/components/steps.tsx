import Link from "next/link";
import { Check } from "lucide-react";
import { cn } from "./ui";

/** v1 핵심 동선 3단계 표시 */
const STEPS = [
  { n: 1, label: "옷 고르기", href: "/catalog" },
  { n: 2, label: "사진으로 AI 피팅", href: "/fitting" },
  { n: 3, label: "결과 저장", href: "/history" },
] as const;

export function StepBar({ current, done = [] }: { current: 1 | 2 | 3; done?: number[] }) {
  return (
    <ol className="flex items-center gap-2 text-[12.5px] font-bold md:gap-3 md:text-[13.5px]" aria-label="이용 단계">
      {STEPS.map((s, i) => {
        const isDone = done.includes(s.n) || s.n < current;
        const on = s.n === current;
        return (
          <li key={s.n} className="flex items-center gap-2 md:gap-3">
            {i > 0 && <span className="h-px w-4 bg-line md:w-8" aria-hidden />}
            <Link href={s.href} aria-current={on ? "step" : undefined} className={cn("flex items-center gap-1.5", on ? "text-ink" : isDone ? "text-ink-2" : "text-muted")}>
              <span className={cn("flex h-5 w-5 items-center justify-center rounded-full text-[11px]", on ? "bg-point text-white" : isDone ? "bg-ink text-white" : "border border-line text-muted")}>
                {isDone && !on ? <Check className="h-3 w-3" strokeWidth={3} /> : s.n}
              </span>
              <span className={cn(!on && "hidden sm:inline")}>{s.label}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}
