"use client";
import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { Loader2, Shirt } from "lucide-react";

/* shadcn/ui 와 같은 방식(cva + tailwind-merge)으로 직접 작성한 기본 컴포넌트 */

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const buttonStyles = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[4px] text-[15px] font-bold transition-colors active:opacity-80 disabled:pointer-events-none disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-point",
  {
    variants: {
      variant: {
        solid: "bg-brand text-white hover:bg-brand-2",
        point: "bg-point text-white hover:bg-[#0047d6]",
        outline: "border border-[#d4d4d4] bg-card text-ink hover:border-ink",
        ghost: "text-ink-2 hover:bg-paper-2 hover:text-ink",
        link: "text-ink underline underline-offset-4 hover:underline px-0 h-auto active:scale-100",
        danger: "border border-[#f5c2c7] bg-card text-[#e42939] hover:bg-[#fff5f5]",
      },
      size: {
        sm: "h-9 px-3.5 text-[13px]",
        md: "h-12 px-5",
        lg: "h-14 px-6 text-[16px]",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: { variant: "solid", size: "md" },
  },
);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonStyles> & { loading?: boolean };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, loading, children, disabled, ...props },
  ref,
) {
  return (
    <button ref={ref} className={cn(buttonStyles({ variant, size }), className)} disabled={disabled || loading} {...props}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
});

export function buttonClass(opts?: VariantProps<typeof buttonStyles> & { className?: string }) {
  return cn(buttonStyles({ variant: opts?.variant, size: opts?.size }), opts?.className);
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        "h-12 w-full rounded-[4px] border border-line bg-card px-4 text-[15px] outline-none transition-colors placeholder:text-muted focus:border-ink",
        className,
      )}
      {...props}
    />
  );
});

export function Label({ children, htmlFor, className }: { children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={cn("mb-1.5 block text-[13px] font-semibold text-ink-2", className)}>
      {children}
    </label>
  );
}

export function Tag({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "signal" | "ok" | "ink" | "point"; className?: string }) {
  const tones = {
    neutral: "bg-paper-2 text-ink-2",
    point: "bg-point-soft text-point",
    signal: "bg-signal-soft text-signal",
    ok: "bg-[#e6f7f1] text-ok",
    ink: "bg-ink text-white",
  };
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-[2px] px-1.5 py-[3px] text-[11px] font-bold leading-none", tones[tone], className)}>
      {children}
    </span>
  );
}

/** 임시·가짜·AI 생성 같은 '사실 고지'를 보여주는 공통 표시 */
export function Notice({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "signal"; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-[4px] px-4 py-3 text-[13px] leading-relaxed",
        tone === "signal" ? "bg-signal-soft text-[#c2410c]" : "bg-paper-2 text-ink-2",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({ eyebrow, title, desc, right }: { eyebrow?: string; title: ReactNode; desc?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-col gap-4 border-b border-ink pb-4 pt-2 md:mb-8 md:flex-row md:items-end md:justify-between">
      <div className="max-w-2xl">
        {eyebrow && <p className="mb-1.5 text-[12px] font-bold text-point">{eyebrow}</p>}
        <h1 className="text-[22px] font-extrabold leading-[1.3] tracking-[-0.03em] md:text-[26px]">{title}</h1>
        {desc && <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">{desc}</p>}
      </div>
      {right}
    </header>
  );
}

export function Empty({ title, desc, action }: { title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 border-y border-line px-6 py-16 text-center">
      <Shirt className="mb-2 h-10 w-10 text-[#c4c4c4]" strokeWidth={1.4} aria-hidden />
      <p className="text-[16px] font-bold">{title}</p>
      {desc && <p className="max-w-sm text-[14px] text-ink-2">{desc}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** 얇은 선 상자 */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("card p-5 md:p-6", className)}>{children}</section>;
}

/** 밑줄 탭 */
export function Segmented<T extends string>({ options, value, onChange, className }: { options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn("inline-flex border-b border-line", className)}>
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}
          className={cn("-mb-px border-b-2 px-3 py-2.5 text-[14px] font-bold transition-colors", value === o.value ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink-2")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 필터 칩 */
export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={cn("shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-semibold transition-colors", active ? "border-ink bg-ink text-white" : "border-line bg-card text-ink-2 hover:border-ink-2")}>
      {children}
    </button>
  );
}
