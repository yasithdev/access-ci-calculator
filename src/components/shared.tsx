import { useLayoutEffect, useRef, useState } from "react"
import { InfoIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

/** Data tables' type and row height, matched to the cards' other text. */
export const compactTable = "text-xs [&_td]:py-1 [&_th]:h-8 [&_.text-xs]:text-[11px]"

/** Class for table columns that phones skip. */
export const desktopOnly = "hidden md:table-cell"

export const fmt = (x: number | null | undefined, digits = 2) =>
  x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** Up to `digits` decimals, trailing zeros dropped. */
export const short = (x: number | null | undefined, digits = 2) =>
  x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: digits })

const variantStyle: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  batch: "secondary", interactive: "outline", preempt: "outline", debug: "outline", restricted: "destructive",
}

export function VariantBadge({ variant }: { variant: string }) {
  return <Badge variant={variantStyle[variant] ?? "outline"}>{variant}</Badge>
}

/** Info icon whose note opens on hover, or on tap where there is no hover. */
export function Hint({ children }: { children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger openOnHover className="inline-flex align-middle text-muted-foreground hover:text-foreground" aria-label="Details">
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent className="w-auto max-w-[min(24rem,calc(100vw-2rem))] text-xs whitespace-normal">{children}</PopoverContent>
    </Popover>
  )
}

/** One line of text that, when wider than its box, scrolls to its end while it or a .marquee-hover ancestor is hovered, and back when left. */
export function Marquee({ text, title, className }: { text: string; title?: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [shift, setShift] = useState(0)
  // Re-measure whenever the box resizes (sidebar, window, late font load).
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setShift(Math.min(0, el.clientWidth - el.scrollWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text])
  return (
    <span ref={box} title={title} className={cn("marquee-hover min-w-0 flex-1 overflow-hidden whitespace-nowrap", className)}>
      <span className={cn("inline-block", shift && "marquee")} style={{ "--marquee-shift": `${shift}px`, "--marquee-time": `${Math.max(0.6, -shift / 60)}s` } as React.CSSProperties}>{text}</span>
    </span>
  )
}

/** A side drawer's rows: a muted label beside its value, one value per row; null values are skipped. */
export function DetailList({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 px-4 text-sm tabular-nums">
      {items.filter(([, v]) => v != null && v !== false).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  )
}
