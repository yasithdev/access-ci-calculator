import { useMemo, useState } from "react"
import { createColumnHelper, createSortedRowModel, rowSortingFeature, sortFns, tableFeatures, useTable } from "@tanstack/react-table"
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"
import { Bar, BarChart, Cell, LabelList, XAxis, YAxis } from "recharts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Slider } from "@/components/ui/slider"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { type Binding, estimate, type Estimate, type JobRequest } from "@/lib/cost"
import { partitions, type Partition } from "@/lib/data"
import { cn } from "@/lib/utils"
import { compactTable, DetailList, desktopOnly, fmt, short, VariantBadge } from "./shared"

const gpuTypes = [...new Set(partitions.filter(p => p.billedPer === "GPU").map(p => p.hardware))].sort()
const resources = [...new Set(partitions.map(p => p.site))].sort()

/** One spec item per row: label on the left, its input and any preference pills on the right. */
// Every row's label column, shared so controls start at one left edge.
const labelColumns = "sm:grid-cols-[4.5rem_1fr] sm:gap-x-4"

function SpecRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={cn("grid gap-1 sm:items-start sm:gap-y-0", labelColumns)}>
      <Label className="text-xs sm:pt-1.5">{label}</Label>
      <div className="grid gap-2">{children}</div>
    </div>
  )
}

/** Multi-select pills, nothing selected meaning any; an option no fitting partition offers is disabled unless selected, so it can still be cleared. */
function Pills({ label, options, available, selected, onChange, colors }: {
  label: string; options: string[]; available: Set<string>; selected: string[]; onChange: (s: string[]) => void; colors?: Record<string, string>
}) {
  return (
    <ToggleGroup multiple variant="outline" size="sm" spacing={1} className="flex-wrap" aria-label={label} value={selected} onValueChange={onChange}>
      {options.map(o => (
        <ToggleGroupItem key={o} value={o} disabled={!available.has(o) && !selected.includes(o)}>
          {/* Uncolored pickers show a hollow dot, so pills keep their shape when "Color by" switches. */}
          <span aria-hidden className={cn("size-2 rounded-full", !colors && "border border-muted-foreground")} style={{ background: colors?.[o] }} />{o}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

// Categorical slots in fixed order (dataviz reference palette); a ninth key takes neutral gray rather than a generated hue.
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
const seriesColors = (keys: string[]) => Object.fromEntries(keys.map((k, i) => [k, SERIES[i] ?? "#8a8a8a"]))
const gpuTypeColors = seriesColors(gpuTypes)
const resourceColors = seriesColors(resources)
type ColorBy = "hardware" | "site"

type Dim = "gpus" | "cores" | "memGiB" | "hours"
// Slider stops: every GPU count up to a full 8-GPU node, then roughly 1.5x steps so small and large jobs both get room.
const STOPS: Record<Dim, number[]> = {
  gpus: [1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 48, 64],
  cores: [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 512, 1024],
  memGiB: [1, 2, 4, 8, 16, 32, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048, 4096],
  hours: [1, 2, 4, 6, 8, 12, 16, 24, 36, 48, 72, 96, 120, 168],
}
const stopLabel: Record<Dim, (x: number) => string> = {
  gpus: x => `${x}`, cores: x => `${x}`, memGiB: x => `${x} GiB`, hours: x => `${x} h`,
}

/** What the bars are priced for: the sliders' values. */
function pricedFor(job: JobRequest, kind: "gpu" | "cpu") {
  return [kind === "gpu" && `${job.gpus} GPU${job.gpus === 1 ? "" : "s"}`, `${job.cores} core${job.cores === 1 ? "" : "s"}`,
    `${short(job.memGiB, 2)} GiB`, stopLabel.hours(job.hours ?? 0)].filter(Boolean).join(" · ")
}

/** Per partition, the bin of the largest stop at which it still fits, the job's other needs held fixed; -1 when the other needs already rule it out. */
function capacityBins(candidates: Partition[], job: JobRequest, dim: Dim) {
  return new Map(candidates.map(p => [p, STOPS[dim].reduce((most, x, i) => (estimate(p, { ...job, [dim]: x }).fits ? i : most), -1)]))
}

/**
 * A minimum slider under the distribution of how much each partition allows; the minimum is the job's need.
 * Every slider starts at 1.
 */
const THUMB_PX = 12 // ui/slider thumb (size-3), kept inside the track ("edge" alignment)

function MinSlider({ label, dim, min, onChange, bins, kept, scale, colorBy }: {
  label: string; dim: Dim; min: string; onChange: (min: string) => void
  bins: Map<Partition, number>; kept: number; colorBy: ColorBy
  scale: number // bar height's full count, fixed while sliding so heights compare across moves
}) {
  const stops = STOPS[dim]
  const last = stops.length - 1
  // The selection as "<min>+ <unit>".
  const unit = { gpus: " GPUs", cores: " cores", memGiB: " GiB", hours: "" }[dim]
  const value = (x: number) => (dim === "hours" ? stopLabel.hours(x) : short(x, 2))
  const selected = `${value(min === "" ? stops[0] : +min)}+${unit}`
  // Bins from the first stop at or above the minimum hold the partitions kept.
  const lo = min === "" ? 0 : (i => (i < 0 ? last : i))(stops.findIndex(x => x >= +min))
  const [keys, colors] = colorBy === "hardware" ? [gpuTypes, gpuTypeColors] : [resources, resourceColors]
  // Cumulative: per stop, how many partitions of each color key fit a job needing that much (their largest fitting stop is at or above it).
  const stacks = stops.map((_, i) => keys.map(k => [...bins].filter(([p, b]) => b >= i && p[colorBy] === k).length))
  const counts = stacks.map(st => st.reduce((a, b) => a + b, 0))
  const peak = Math.max(1, scale)
  const total = counts[0]
  const inset = `calc(${50 / stops.length}% - ${THUMB_PX / 2}px)`
  return (
    <div className="grid content-start gap-1.5">
      <Label className="text-xs">{label}</Label>
      {/* Bars share the width equally; the slider is inset half a bar column (less the thumb's half) so each step sits under its bar. */}
      <div className="grid min-w-0 gap-1.5">
        <div className="flex h-10 items-end gap-px border-t border-dashed border-border" aria-hidden>
          {counts.map((c, i) => (
            <div key={i} className="flex h-full flex-1 items-end justify-center"
              title={`${c} partition${c === 1 ? "" : "s"} fit ${stopLabel[dim](stops[i])}${i === last ? " or more" : ""}${keys.map((k, j) => stacks[i][j] ? `\n${k}: ${stacks[i][j]}` : "").join("")}`}>
              <div className={cn("flex w-2 flex-col-reverse gap-px overflow-hidden rounded-t-full", i < lo && "opacity-25")} style={{ height: c ? `${Math.max(8, (c / peak) * 100)}%` : 0 }}>
                {keys.map((k, j) => stacks[i][j] > 0 && <div key={k} style={{ flex: `${stacks[i][j]} 0 0`, background: colors[k] }} />)}
              </div>
            </div>
          ))}
        </div>
        <Slider aria-label={label} style={{ marginInline: inset, width: `calc(100% - 2 * ${inset})` }} min={0} max={last} step={1} value={[lo]}
          // A minimum keeps everything from the thumb rightwards, so fill that side of the track.
          className="**:data-[slot=slider-track]:bg-primary **:data-[slot=slider-range]:bg-muted"
          onValueChange={v => { const a = Array.isArray(v) ? v[0] : v; onChange(String(stops[a])) }} />
        <div className="-mt-1 grid grid-cols-[1fr_auto_1fr] items-baseline gap-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          <span aria-hidden>{stopLabel[dim](stops[0])}</span>
          <span title={`${kept} of ${total} partitions fit${total > kept ? `, ${total - kept} filtered out` : ""}`}>
            <span className="text-foreground">{selected}</span> ({kept} of {total})
          </span>
          <span className="text-right" aria-hidden>{stopLabel[dim](stops[last])}+</span>
        </div>
      </div>
    </div>
  )
}

const NO_MATCH = "No partition matches these filters and fits this job."
const chartConfig = { credits: { label: "Credits", color: "var(--primary)" } } satisfies ChartConfig

// Canvas text width for the chart's 12px labels, so a cost can start after a name that outruns its bar.
const measure = document.createElement("canvas").getContext("2d")
let fontFamily = ""
const labelWidth = (text: string, bold = false) => {
  if (!measure) return text.length * 6.5
  fontFamily ||= getComputedStyle(document.body).fontFamily
  measure.font = `${bold ? 600 : 400} 12px ${fontFamily}`
  return measure.measureText(text).width
}

/** The run's total: credits where ACCESS publishes a rate, else the cluster's own units. */
const totalCost = (e: Estimate, hours: number) =>
  e.creditsPerHour != null ? fmt(e.creditsPerHour * hours) : `${short(e.unitsPerHour * hours, 2)} ${e.partition.unit}`

/** Total cost of the run per fitting partition: a credits bar where ACCESS publishes a rate, else the cluster's own units; a click picks the row. */
function CostChart({ rows, hours, onPick }: { rows: Estimate[]; hours: number; onPick: (e: Estimate) => void }) {
  const [active, setActive] = useState<number | null>(null)
  const data = rows.map(e => {
    const name = `${e.partition.site} · ${e.partition.label}`
    return { name, credits: e.creditsPerHour != null ? e.creditsPerHour * hours : 0, label: [name, totalCost(e, hours)] }
  })
  return rows.length ? (
    <ChartContainer config={chartConfig} className="aspect-auto w-full cursor-pointer [&_.recharts-surface:focus:not(:focus-visible)]:outline-none" style={{ height: data.length * 26 }}>
      {/* Names sit inside each bar's row and costs after its end, so narrow screens keep the bars full width. */}
      <BarChart accessibilityLayer data={data} layout="vertical" margin={{ left: 0, right: 96 }} barCategoryGap={3}
        onMouseMove={state => setActive(state.activeTooltipIndex == null ? null : Number(state.activeTooltipIndex))} onMouseLeave={() => setActive(null)}
        onClick={state => state.activeTooltipIndex != null && onPick(rows[Number(state.activeTooltipIndex)])}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="name" hide />
        <ChartTooltip cursor={false} content={() => null} />
        <Bar dataKey="credits" fill="var(--color-credits)" radius={4} minPointSize={2} isAnimationActive={false}>
          {data.map((d, i) => <Cell key={d.name} fillOpacity={i === active ? 0.6 : 0.25} />)}
          {/* One unwrapped line; Recharts would wrap a plain label to its bar's width. */}
          <LabelList dataKey="label" content={({ x, y, width, height, value, index }) => {
            if (!Array.isArray(value)) return null
            const [name, cost] = value as string[]
            const left = +(x ?? 0) + 6
            return (
              <text y={+(y ?? 0) + +(height ?? 0) / 2} dy="0.35em" className={cn("pointer-events-none text-xs", index === active && "font-semibold")}>
                <tspan x={left} className="fill-foreground">{name}</tspan>
                <tspan x={Math.max(+(x ?? 0) + +(width ?? 0), left + labelWidth(name, index === active)) + 8} className="fill-muted-foreground tabular-nums">{cost}</tspan>
              </text>
            )
          }} />
        </Bar>
      </BarChart>
    </ChartContainer>
  ) : <p className="text-sm text-muted-foreground">{NO_MATCH}</p>
}

/** The run's cost on every fitting partition, as a chart or a sortable table; picking a bar opens its row in a side drawer. */
function CostCard({ rows, hours, priced }: { rows: Estimate[]; hours: number; priced: string }) {
  const [view, setView] = useState<"chart" | "table">("chart")
  const [picked, setPicked] = useState<Estimate | null>(null)
  const [open, setOpen] = useState(false)
  const pick = (e: Estimate) => { setPicked(e); setOpen(true) }
  return (
    <Card>
      <CardHeader>
        <CardTitle>ACCESS Credits for Job</CardTitle>
        <CardDescription className="font-medium text-foreground">{priced}</CardDescription>
        <CardAction>
          <ToggleGroup variant="outline" size="sm" spacing={1} aria-label="Show as" value={[view]} onValueChange={v => v[0] && setView(v[0] as "chart" | "table")}>
            <ToggleGroupItem value="chart">Chart</ToggleGroupItem>
            <ToggleGroupItem value="table">Table</ToggleGroupItem>
          </ToggleGroup>
        </CardAction>
      </CardHeader>
      <CardContent>{view === "chart" ? <CostChart rows={rows} hours={hours} onPick={pick} /> : <ResultsTable rows={rows} onPick={pick} />}</CardContent>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent>{picked && <EstimateDetails e={picked} hours={hours} />}</SheetContent>
      </Sheet>
    </Card>
  )
}

/** One fitting partition's row of the results table, laid out label over value for the side drawer. */
function EstimateDetails({ e, hours }: { e: Estimate; hours: number }) {
  const p = e.partition
  const items: [string, React.ReactNode][] = [
    ["Hardware", p.hardware],
    ["Nodes", `${e.nodes}${p.exclusiveNode ? " (whole node)" : ""}`],
    ...(e.gpus > 0 ? [["GPUs", e.gpus] as [string, React.ReactNode]] : []),
    ["Cores", short(e.cores, 0)],
    ["Memory", `${short(e.memGiB, 1)} GiB`],
    ["Billed by", <Badge variant="outline" className={cn("border-transparent", bindingTint[e.binding])}>{e.binding}</Badge>],
    ...(e.gpuEquivalents != null && e.gpuEquivalents > e.gpus + 1e-9 ? [["GPU-equivalents", short(e.gpuEquivalents, 2)] as [string, React.ReactNode]] : []),
    [`${p.unit} / hr`, short(e.unitsPerHour, 3)],
    ...(p.usageFactor !== 1 ? [["Usage factor", `×${p.usageFactor}`] as [string, React.ReactNode]] : []),
    ["Credits / hr", e.creditsPerHour == null ? "no ACCESS rate" : fmt(e.creditsPerHour)],
    [`Total for ${short(hours, 2)} h`, `${totalCost(e, hours)}${e.creditsPerHour != null ? " credits" : ""}`],
  ]
  return (
    <>
      <SheetHeader>
        <SheetDescription>{p.site}</SheetDescription>
        <SheetTitle className="flex items-center gap-2">{p.label} <VariantBadge variant={p.variant} /></SheetTitle>
        {p.nuance && <p className="text-sm text-muted-foreground">{p.nuance}</p>}
      </SheetHeader>
      <DetailList items={items} />
    </>
  )
}

/** Credits first (cheapest ACCESS charge), then units for clusters without an ACCESS rate. */
const byCost = (a: Estimate, b: Estimate) =>
  (a.creditsPerHour ?? Infinity) - (b.creditsPerHour ?? Infinity) || a.unitsPerHour - b.unitsPerHour

const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel(), sortFns, columnMeta: {} as { className?: string } })
const col = createColumnHelper<typeof features, Estimate>()
const allocation = (e: Estimate) => [e.nodes, e.gpus, e.cores, e.memGiB]
/** Result columns; `meta.className` right-aligns numbers and hides secondary columns on phones. */
const columns = col.columns([
  col.accessor(e => `${e.partition.site} ${e.partition.label}`, { id: "partition", header: "Partition", cell: c => <PartitionCell e={c.row.original} /> }),
  col.accessor(e => e.partition.hardware, { id: "hardware", header: "Hardware", meta: { className: desktopOnly } }),
  col.accessor(e => e.nodes, {
    id: "allocated", header: "Allocated", cell: c => <AllocatedCell e={c.row.original} />,
    sortFn: (a, b) => allocation(a.original).reduce((d, x, i) => d || x - allocation(b.original)[i], 0),
  }),
  col.accessor(e => e.binding, { id: "binding", header: "Billed by", cell: c => <BindingCell e={c.row.original} />, meta: { className: desktopOnly } }),
  col.accessor(e => e.unitsPerHour, { id: "sus", header: "SUs / hr", cell: c => <SusCell e={c.row.original} />, meta: { className: "text-right" } }),
  col.accessor(e => e.creditsPerHour ?? undefined, {
    id: "credits", header: "Credits / hr", sortUndefined: "last", meta: { className: "text-right font-medium" },
    cell: c => c.getValue() == null ? <span className="font-normal text-muted-foreground">no ACCESS rate</span> : fmt(c.getValue()),
  }),
])

function ResultsTable({ rows, onPick }: { rows: Estimate[]; onPick: (e: Estimate) => void }) {
  const table = useTable({ features, columns, data: rows, getRowId: e => `${e.partition.cluster}/${e.partition.label}` })
  return (
    <Table className={compactTable}>
      <TableHeader>
        {table.getHeaderGroups().map(g => (
          <TableRow key={g.id}>
            {g.headers.map(h => {
              const sorted = h.column.getIsSorted()
              const Icon = sorted === "asc" ? ArrowUpIcon : sorted === "desc" ? ArrowDownIcon : ArrowUpDownIcon
              return (
                <TableHead key={h.id} className={h.column.columnDef.meta?.className} aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : "none"}>
                  <Button variant="ghost" size="sm" className="-mx-2" onClick={h.column.getToggleSortingHandler()}>
                    <table.FlexRender header={h} /> <Icon className={sorted ? "" : "opacity-40"} />
                  </Button>
                </TableHead>
              )
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.length ? table.getRowModel().rows.map(r => (
          <TableRow key={r.id} tabIndex={0} className="cursor-pointer" onClick={() => onPick(r.original)}
            onKeyDown={ev => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), onPick(r.original))}>
            {r.getAllCells().map(c => <TableCell key={c.id} className={cn("tabular-nums", c.column.columnDef.meta?.className)}><table.FlexRender cell={c} /></TableCell>)}
          </TableRow>
        )) : (
          <TableRow><TableCell colSpan={columns.length} className="py-8 text-center text-muted-foreground">{NO_MATCH}</TableCell></TableRow>
        )}
      </TableBody>
    </Table>
  )
}

const jobKinds = { gpu: "GPU", cpu: "CPU-only" }
const colorByLabels: Record<ColorBy, string> = { hardware: "GPU type", site: "Site" }

export function Calculator() {
  const [kind, setKind] = useState<"gpu" | "cpu">("gpu")
  // Each resource is the minimum the job needs, as a field string; see MinSlider.
  const [need, setNeed] = useState<Record<Dim, string>>({ gpus: "1", cores: "1", memGiB: "1", hours: "1" })
  const setDim = (d: Dim) => (min: string) => setNeed(r => ({ ...r, [d]: min }))
  const { gpus, cores, memGiB: mem, hours } = need
  const [gpuTypeFilter, setGpuTypeFilter] = useState<string[]>([])
  const [resourceFilter, setResourceFilter] = useState<string[]>([])
  const [showRestricted, setShowRestricted] = useState(false)
  const [gpuColorBy, setGpuColorBy] = useState<ColorBy>("hardware")
  const colorBy: ColorBy = kind === "gpu" ? gpuColorBy : "site"

  const h = Math.max(0, +hours || 0)
  const { job, rows, bins, available, scale } = useMemo(() => {
    const job: JobRequest = {
      gpus: kind === "cpu" ? 0 : Math.max(1, Math.round(+gpus || 1)), cores: Math.max(1, +cores || 1),
      memGiB: Math.max(1, +mem || 1), hours: h,
    }
    const typeOk = (p: Partition) => !job.gpus || !gpuTypeFilter.length || gpuTypeFilter.includes(p.hardware)
    const siteOk = (p: Partition) => !resourceFilter.length || resourceFilter.includes(p.site)
    const visible = partitions.filter(p => showRestricted || p.variant !== "restricted")
    const fitting = visible.map(p => estimate(p, job)).filter(e => e.fits)
    // Each picker offers what fits the job under the other picker's choice.
    const available = {
      types: new Set(fitting.filter(e => siteOk(e.partition)).map(e => e.partition.hardware)),
      sites: new Set(fitting.filter(e => typeOk(e.partition)).map(e => e.partition.site)),
    }
    const candidates = visible.filter(p => typeOk(p) && siteOk(p))
    // Partitions of this job's kind that the pickers allow: the histograms' fixed full height.
    const scale = candidates.filter(p => (p.billedPer === "GPU") === (kind === "gpu")).length
    const dims: Dim[] = kind === "gpu" ? ["gpus", "cores", "memGiB", "hours"] : ["cores", "memGiB", "hours"]
    const bins = Object.fromEntries(dims.map(d => [d, capacityBins(candidates, job, d)])) as Partial<Record<Dim, Map<Partition, number>>>
    return { job, rows: fitting.filter(e => typeOk(e.partition) && siteOk(e.partition)).sort(byCost), bins, available, scale }
  }, [kind, h, need, gpuTypeFilter, resourceFilter, showRestricted])
  const priced = pricedFor(job, kind)

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Job Requirement</CardTitle>
          <CardDescription className="flex items-center gap-2">
            <Label className="text-xs">Job type</Label>
            <Select items={jobKinds} value={kind} onValueChange={v => v && setKind(v as "gpu" | "cpu")}>
              <SelectTrigger size="sm" aria-label="Job type" className="min-w-28"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(jobKinds).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </CardDescription>
          {/* Right end of the title row (color by) and of the job type row (restricted partitions). */}
          <CardAction className="-mt-1 grid justify-items-end gap-2">
            <div className="flex items-center gap-2">
              <Label className="text-xs">Color by</Label>
              <Select items={colorByLabels} value={colorBy} onValueChange={v => v && setGpuColorBy(v as ColorBy)}>
                <SelectTrigger size="sm" aria-label="Color by" className="min-w-28"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {/* CPU-only jobs have no GPU type to color by. */}
                  {Object.entries(colorByLabels).map(([value, label]) => <SelectItem key={value} value={value} disabled={value === "hardware" && kind === "cpu"}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox checked={showRestricted} onCheckedChange={setShowRestricted} /> Include restricted partitions
            </label>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-3">
          <SpecRow label="Site">
            <Pills label="Site" options={resources} available={available.sites} selected={resourceFilter} onChange={setResourceFilter} colors={colorBy === "site" ? resourceColors : undefined} />
          </SpecRow>
          {kind === "gpu" && (
            <SpecRow label="GPU type">
              <Pills label="GPU type" options={gpuTypes} available={available.types} selected={gpuTypeFilter} onChange={setGpuTypeFilter} colors={colorBy === "hardware" ? gpuTypeColors : undefined} />
            </SpecRow>
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-x-8 gap-y-3">
          {kind === "gpu" && <MinSlider label="GPUs" dim="gpus" min={need.gpus} onChange={setDim("gpus")} bins={bins.gpus!} kept={rows.length} scale={scale} colorBy={colorBy} />}
          <MinSlider label="Cores" dim="cores" min={need.cores} onChange={setDim("cores")} bins={bins.cores!} kept={rows.length} scale={scale} colorBy={colorBy} />
          <MinSlider label="Memory (GiB)" dim="memGiB" min={need.memGiB} onChange={setDim("memGiB")} bins={bins.memGiB!} kept={rows.length} scale={scale} colorBy={colorBy} />
          <MinSlider label="Hours" dim="hours" min={need.hours} onChange={setDim("hours")} bins={bins.hours!} kept={rows.length} scale={scale} colorBy={colorBy} />
          </div>
        </CardContent>
      </Card>

      <CostCard rows={rows} hours={h} priced={priced} />
    </div>
  )
}

function PartitionCell({ e: { partition: p } }: { e: Estimate }) {
  return (
    <>
      <div className="text-xs text-muted-foreground">{p.site}</div>
      <div className="flex items-center gap-2 font-medium">{p.label} <VariantBadge variant={p.variant} /></div>
    </>
  )
}

function AllocatedCell({ e }: { e: Estimate }) {
  return (
    <>
      {e.nodes} node{e.nodes > 1 ? "s" : ""}{e.gpus > 0 && ` · ${e.gpus} GPU${e.gpus > 1 ? "s" : ""}`}{e.partition.exclusiveNode && " (whole node)"}
      <div className="text-xs text-muted-foreground">{short(e.cores, 0)} cores · {short(e.memGiB, 1)} GiB</div>
    </>
  )
}

// Light, distinct tints per resource that drives the bill.
const bindingTint: Record<Binding, string> = {
  GPU: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200", cores: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  memory: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200", node: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
}

function BindingCell({ e }: { e: Estimate }) {
  return (
    <>
      <Badge variant="outline" className={cn("border-transparent", bindingTint[e.binding])}>{e.binding}</Badge>
      {e.gpuEquivalents != null && e.gpuEquivalents > e.gpus + 1e-9 && <div className="text-xs text-muted-foreground">{short(e.gpuEquivalents, 2)} GPU-equiv.</div>}
    </>
  )
}

function SusCell({ e: { unitsPerHour, partition: p } }: { e: Estimate }) {
  return (
    <>
      {short(unitsPerHour, 3)}
      <div className="text-xs text-muted-foreground">{p.unit}{p.usageFactor !== 1 && ` · ×${p.usageFactor}`}</div>
    </>
  )
}
