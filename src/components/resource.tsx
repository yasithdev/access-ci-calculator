import { useState } from "react"
import katex from "katex"
import "katex/dist/katex.min.css"
import { CpuIcon, GpuIcon, MemoryStickIcon, ServerIcon } from "lucide-react"
import type { IconType } from "react-icons"
import { SiArm, SiIntel, SiNvidia } from "react-icons/si"
import { Badge } from "@/components/ui/badge"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { jobCheck } from "@/lib/cost"
import { cn } from "@/lib/utils"
import { nodeProbes, nodeTypes, notes, partitions, ratesCapturedAt, resources, type NodeType, type Partition } from "@/lib/data"
import { compactTable, DetailList, fmt, Hint, Marquee, short, VariantBadge } from "./shared"

/** The calculator's steps, as src/lib/cost.ts estimate() runs them for one partition: the two results first, then each term. */
const math = (tex: string) => katex.renderToString(tex, { displayMode: true, fleqn: true })
const results = math(String.raw`\begin{aligned}
\text{credits} &= \text{SU} \cdot r_\text{ACCESS} \\
\text{SU} &= h \cdot \begin{cases} g' \, r_\text{stated} & \text{if stated} \\ B u / k & \text{else} \end{cases}
\end{aligned}`)
const symbols: [string, string][] = [
  ["h, g, c, m", "hours, GPUs, cores, memory (GiB) requested"],
  ["g', c', n", "GPUs, cores, nodes allocated"],
  ["g_N, c_N, m_N, N", "GPUs, cores, GiB per node; nodes in partition"],
  ["w_g, w_c, w_m, w_n", "billing weights per GPU, core, GiB, node"],
  ["\\mu", "GiB per core (MaxMemPerCPU)"],
  ["u", "QOS UsageFactor"],
  ["k", "billing-hours per SU"],
  ["r_\\text{ACCESS}", "ACCESS credits per SU"],
  ["r_\\text{stated}", "maintainers' SUs per GPU-hour"],
].map(([sym, meaning]) => [katex.renderToString(sym), meaning])
const terms = math(String.raw`\begin{aligned}
B &= \textstyle\big\lfloor \bigoplus(w_g g',\ w_c c',\ w_m m,\ w_n n) \big\rfloor \\
\oplus &= \begin{cases} \max & \text{MAX\_TRES} \\ + & \text{else} \end{cases} \\[6pt]
n &= \begin{cases} \lceil g / g_N \rceil & g > 0 \\ \max(1,\ \lceil c / c_N \rceil,\ \lceil m / m_N \rceil) & \text{else} \end{cases} \\[6pt]
g' &= \begin{cases} n \, g_N & \text{whole node} \\ g & \text{else} \end{cases} \\[6pt]
c' &= \begin{cases} n \, c_N & \text{whole node} \\ \max(c,\ n,\ \lceil m / \mu \rceil) & \text{else} \end{cases}
\end{aligned}`)
const fits = math(String.raw`\text{fits} \iff \begin{cases} (g > 0) = \text{GPU partition} \\ n \le \min(N,\ \text{MaxNodes}) \\ c' \le n \, c_N \\ m \le n \, m_N \\ (g, c', m) \le \text{MaxTRES} \\ h \le \text{MaxTime} \end{cases}`)

/** A billing weight's unit: per hour in SU when 1 billing-hour is 1 SU, else in the cluster's own units. */
const billingUnit = (perUnitHours: number, unit = "SU") => perUnitHours === 1 ? `${unit}/hr` : "units/hr"

export const sites = [...new Map(partitions.map(p => [p.site, p.cluster])).entries()]

function Weights({ p }: { p: Partition }) {
  const parts = [
    p.weights.gpu && `${short(p.weights.gpu, 4)} / GPU`,
    p.weights.cpu && `${short(p.weights.cpu, 4)} / core`,
    p.weights.memPerGiB && `${short(p.weights.memPerGiB, 4)} / GiB`,
    p.weights.node && `${short(p.weights.node, 4)} / node`,
  ].filter(Boolean)
  return (
    <>
      {parts.length ? parts.join(" · ") : "none"}
      <div className="text-xs break-all text-muted-foreground"><code>TRESBillingWeights={p.tresBillingWeights}</code></div>
    </>
  )
}

/** How many of our past jobs under the current weights Slurm billed exactly as the formula predicts, and from which day. */
function FormulaCheck({ p }: { p: Partition }) {
  const c = jobCheck(p)
  if (!c.total) return <span className="text-muted-foreground">no jobs</span>
  const ok = c.matched === c.total
  return (
    <div className="flex items-center gap-1.5">
      <Badge variant={ok ? "secondary" : "destructive"}>{c.matched}/{c.total} jobs</Badge>
      <span className="text-xs text-muted-foreground">since {c.since}</span>
      {c.changedAfter && <Hint>Current weights took effect after {c.changedAfter}: {c.older} earlier job{c.older === 1 ? "" : "s"}, up to the last one Slurm billed differently, ran under older weights and are not checked. Slurm keeps no record of when weights change.</Hint>}
      {!ok && <Hint>{c.mismatches.map(m => `${m.count}× ${m.alloc.gpus ? `${m.alloc.gpus} GPU, ` : ""}${m.alloc.cores} cores, ${short(m.alloc.memGiB, 2)} GiB: recorded ${m.recorded}, formula ${m.predicted}`).join("; ")}</Hint>}
    </div>
  )
}

const limitText = ({ maxPerJob: m }: Partition) => [
  isFinite(m.nodes) && `${m.nodes} node${m.nodes > 1 ? "s" : ""}`, isFinite(m.gpus) && `${m.gpus} GPU${m.gpus > 1 ? "s" : ""}`,
  isFinite(m.cores) && `${m.cores} cores`, isFinite(m.memGiB) && gib(m.memGiB),
].filter(Boolean).join(" · ")

const gib = (x: number) => `${short(x, 0)} GiB`
// AMD's square mark (Bootstrap Icons' path), padded so its ink is as tall as the NVIDIA wordmark's (66% of the box) instead of edge to edge.
const AmdMark: IconType = ({ className, style }) => (
  <svg aria-hidden viewBox="-3.9 -4.1 24.2 24.2" fill="currentColor" className={className} style={style}>
    <path d="m.334 0 4.358 4.359h7.15v7.15l4.358 4.358V0zM.2 9.72l4.487-4.488v6.281h6.28L6.48 16H.2z" />
  </svg>
)

// Brand colors: NVIDIA green, AMD red, Intel and Arm blue.
const vendor: Record<string, { Icon: IconType; color: string }> = {
  AMD: { Icon: AmdMark, color: "#ED1C24" }, ARM: { Icon: SiArm, color: "#0091BD" }, Intel: { Icon: SiIntel, color: "#0071C5" }, NVIDIA: { Icon: SiNvidia, color: "#76B900" },
}

// Vendor and CPU family from what Slurm itself reports, for node types no probe job has run on yet.
const gpuVendorOf = (model: string) => /^MI\d/i.test(model) ? "AMD" : /^(G?[ABHLTV]\d|RTX)/i.test(model) ? "NVIDIA" : undefined
function cpuFamilyOf(features: string[]) {
  const zen = features.map(f => /^zen(\d)$/i.exec(f)?.[1]).find(Boolean)
  return zen ? { vendor: "AMD", name: `AMD Zen ${zen}`, source: `Slurm node feature zen${zen}` } : undefined
}

/** A set of nodes picked from a hardware card or a partition row; everything sharing a node with it lights up. */
type NodeSelection = { id: string; nodes: Set<string> }

function useNodeHighlight() {
  const [hovered, setHovered] = useState<NodeSelection | null>(null)
  const [pinned, setPinned] = useState<NodeSelection | null>(null)
  const active = hovered ?? pinned
  const togglePin = (sel: NodeSelection) => setPinned(pinned?.id === sel.id ? null : sel)
  // Hover only from a mouse: a tap fires pointerenter without a matching leave, which would mask the pin.
  const hover = (sel: NodeSelection) => ({
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === "mouse" && setHovered(sel),
    onPointerLeave: () => setHovered(null),
  })
  return {
    hover,
    isLit: (nodes: Iterable<string>) => active != null && [...nodes].some(n => active.nodes.has(n)),
    isPinned: (id: string) => pinned?.id === id,
    handlers: (sel: NodeSelection) => ({
      ...hover(sel),
      onClick: () => togglePin(sel),
    }),
  }
}

/** Hardware on the resource: each node counted once, under a GPU partition's spec when one holds it. */
function HardwareSummary({ rows, arch, highlight }: { rows: Partition[]; arch?: string; highlight: ReturnType<typeof useNodeHighlight> }) {
  const visible = new Set(rows.flatMap(p => p.nodes))
  const types = nodeTypes.map((t, i) => ({ t, i })).filter(({ t }) => t.cluster === rows[0]?.cluster).map(({ t, i }) => {
    const nodes = new Set([...t.nodes].filter(n => visible.has(n)))
    const gpuPartition = rows.find(p => p.gpusPerNode > 0 && p.nodes.some(n => nodes.has(n)))
    const features = [...new Set(rows.filter(p => p.nodes.some(n => nodes.has(n))).flatMap(p => p.nodeFeatures))]
    return { key: String(i), type: t, nodes, features, hardware: gpuPartition?.hardware ?? "CPU-only" }
  }).filter(x => x.nodes.size > 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Hardware</CardTitle>
      </CardHeader>
      <CardContent>
        {/* One scrolling row: GPU node types, then CPU-only ones, each set opened by a thin labeled box. */}
        <div className="relative -m-1 flex gap-3 overflow-x-auto p-1 pb-2">
          {[true, false].map(gpu => {
            const set = types.filter(x => (x.type.gpus.length > 0) === gpu)
              .sort((a, b) => a.hardware.localeCompare(b.hardware) || a.type.memGiB - b.type.memGiB)
            return set.length > 0 && [
              <div key={`rule:${gpu}`} className="grid shrink-0 place-items-center self-stretch rounded-lg border bg-muted/40 px-px">
                <span className="rotate-180 text-xs leading-none tracking-wide text-muted-foreground [writing-mode:vertical-rl]">{gpu ? "GPU" : "CPU"}</span>
              </div>,
              ...set.map(({ key, ...x }) => <NodeCard key={key} id={`card:${key}`} arch={arch} highlight={highlight} {...x} />),
            ]
          })}
        </div>
      </CardContent>
    </Card>
  )
}

/** One node type: its vendor, CPU model, count and per-node GPUs, cores and memory; hover or click lights its partitions. */
function NodeCard({ id, arch, highlight, type, hardware, nodes, features }:
  { id: string; arch?: string; highlight: ReturnType<typeof useNodeHighlight>; type: NodeType; hardware: string; nodes: Set<string>; features: string[] }) {
  const gpu = type.gpus.length > 0
  const probe = nodeProbes.find(x => x.cluster === type.cluster && type.nodes.has(x.node))
  const family = probe ? undefined : cpuFamilyOf(features)
  const cpuVendor = vendor[probe?.cpu_vendor ?? family?.vendor ?? ""]
  const gpuVendor = vendor[probe?.gpu_vendor ?? gpuVendorOf(hardware) ?? ""]
  const CpuVendor = cpuVendor?.Icon ?? CpuIcon
  const GpuVendor = gpuVendor?.Icon ?? GpuIcon
  const nodeVendor = gpu ? gpuVendor : cpuVendor
  const NodeIcon = nodeVendor?.Icon ?? ServerIcon
  // Border and highlight ring wear the CPU vendor's color, the spec box the GPU vendor's; unprobed or GPU-less stays neutral.
  const vendorColorVars = { "--cpu": cpuVendor?.color ?? "var(--muted-foreground)", "--gpu": (gpu && gpuVendor?.color) || "transparent" } as React.CSSProperties
  return (
    <button type="button" aria-pressed={highlight.isPinned(id)} {...highlight.handlers({ id, nodes })} style={vendorColorVars}
      className={cn("marquee-hover grid w-auto min-w-44 shrink-0 grid-cols-1 content-start gap-2 rounded-lg border border-(--cpu)/50 p-3 text-left", highlight.isLit(nodes) && "ring-2 ring-(--cpu)")}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium" title="Node type"><NodeIcon aria-hidden className="size-4" style={{ color: nodeVendor?.color }} />{hardware}</span>
        <span className="text-sm text-muted-foreground tabular-nums">× {nodes.size.toLocaleString()}</span>
      </div>
      {/* The CPU name scrolls rather than widening the card; only the spec rows set its width. */}
      <div className="-mt-1 flex items-center gap-2 text-xs text-muted-foreground [contain:inline-size]">
        <Marquee text={probe?.cpu_name ?? family?.name ?? ""} title={probe ? `${probe.cpu_model}${probe.gpu_model && `, ${probe.gpu_model}`}: run on ${probe.node}, ${probe.probed_at}` : family?.source} />
        {(probe?.arch ?? arch) && <Badge variant="outline" className="shrink-0" title="CPU architecture">{probe?.arch ?? arch}</Badge>}
      </div>
      <div className="grid gap-1 rounded-md bg-(--gpu)/10 p-2 text-sm tabular-nums [&_svg]:size-4 [&_svg]:text-muted-foreground">
        {gpu && (
          <span className="flex items-center gap-2" title="GPUs"><GpuVendor aria-hidden style={{ color: gpuVendor?.color }} />
            {type.gpus.length > 1
              ? <span className="whitespace-nowrap">{type.gpus.map((g, i) => <span key={g.type}>{i > 0 && ", "}× {g.count}
                {/* Only the GPU the card's title doesn't already name. */}
                {g.type.toLowerCase() !== hardware.toLowerCase() && <> <span className="text-xs text-muted-foreground uppercase">{g.type}</span></>}</span>)}</span>
              : <>× {type.gpus[0].count}<span className="sr-only"> GPUs</span></>}
          </span>
        )}
        <span className="flex items-center gap-2" title="Cores"><CpuVendor aria-hidden style={{ color: cpuVendor?.color }} /> × {type.cores}<span className="sr-only"> cores</span></span>
        <span className="flex items-center gap-2" title="Memory Slurm can allocate per node"><MemoryStickIcon aria-hidden /> {gib(type.memGiB)}<span className="sr-only"> memory</span></span>
      </div>
    </button>
  )
}

/** What a GPU's charge covers: stated rate, the GPU alone, or cores and memory up to the GPU's weight (MAX_TRES). */
function gpuBillingNote(p: Partition) {
  if (p.statedUnitsPerGpuHour != null) return "priced per GPU by the maintainers"
  const extras = [p.freeCoresPerGpu != null && `${short(p.freeCoresPerGpu)} cores`, p.freeMemGiBPerGpu != null && `${short(p.freeMemGiBPerGpu)} GiB`].filter(Boolean)
  if (!extras.length) return "only the GPU is billed"
  return p.combine === "max" ? `billed beyond ${extras.join(" or ")}` : "cores and memory billed on top"
}

export function ResourcePage({ site, cluster }: { site: string; cluster: string }) {
  const [showRestricted, setShowRestricted] = useState(false)
  const all = partitions.filter(p => p.site === site)
  const rows = all.filter(p => showRestricted || p.variant !== "restricted")
  const scale = resources.find(s => s.cluster === cluster)
  const unit = billingUnit(all[0].billingPerUnitHour, scale?.unit)
  const combine = all[0].combine === "max" ? "largest weighted resource (MAX_TRES)" : "sum of weighted resources"
  const highlight = useNodeHighlight()
  const [picked, setPicked] = useState<Partition | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <div className="grid gap-6">
      <HardwareSummary rows={rows} arch={scale?.arch} highlight={highlight} />
      <Card>
        <CardHeader>
          <CardTitle>Partitions</CardTitle>
          {all.some(p => p.variant === "restricted") && (
            <CardAction>
              <label className="flex items-center gap-2 text-sm"><Switch checked={showRestricted} onCheckedChange={setShowRestricted} /> Include restricted partitions</label>
            </CardAction>
          )}
          <CardDescription>
            Limits and rates. Billing weights are in {unit}{all[0].billingPerUnitHour !== 1 && `; ${all[0].billingPerUnitHour.toLocaleString()} units = 1 ${scale?.unit ?? "SU"}`}. Billed by the {combine}.
            {scale?.evidence && <> <Hint>{scale.evidence} (checked {scale.checked_at})</Hint></>}
            {rows.some(p => p.statedUnitsPerGpuHour != null) && " A stated rate overrides the weights."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table className={compactTable}>
            <TableHeader>
              <TableRow>
                <TableHead>Partition</TableHead>
                <TableHead className="text-right">Nodes</TableHead>
                <TableHead>Node spec</TableHead>
                <TableHead className="text-right">SUs / resource-hr</TableHead>
                <TableHead className="text-right">Credits / resource-hr</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(p => {
                const openDetails = () => { setPicked(p); setOpen(true) }
                return (
                  <TableRow key={p.label} tabIndex={0} className="cursor-pointer" data-state={highlight.isLit(p.nodes) ? "selected" : undefined}
                    {...highlight.hover({ id: `row:${p.label}`, nodes: new Set(p.nodes) })}
                    onClick={openDetails} onKeyDown={e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openDetails())}>
                    <TableCell><div className="flex items-center gap-2 font-medium">{p.label} <VariantBadge variant={p.variant} /></div></TableCell>
                    <TableCell className="text-right tabular-nums">{p.nodeCount}</TableCell>
                    <TableCell className="tabular-nums">{nodeSpec(p)}</TableCell>
                    <TableCell className="text-right tabular-nums">{short(p.unitsPerBilledHour, 3)} <span className="text-xs text-muted-foreground">/ {p.billedPer}-h</span></TableCell>
                    <TableCell className="text-right tabular-nums">{p.creditsPerBilledHour != null ? fmt(p.creditsPerBilledHour) : <span className="text-muted-foreground">—</span>}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardContent>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent>{picked && <PartitionDetails p={picked} unit={unit} />}</SheetContent>
        </Sheet>
      </Card>
    </div>
  )
}

const nodeSpec = (p: Partition) => `${p.gpusPerNode > 0 ? `${p.gpusPerNode} GPUs · ` : ""}${p.coresPerNode} cores · ${short(p.memPerNodeGiB, 1)} GiB`

/** One partition's row of the partitions table with everything the table leaves out, for the side drawer. */
function PartitionDetails({ p, unit }: { p: Partition; unit: string }) {
  return (
    <>
      <SheetHeader>
        <SheetDescription>{p.site}</SheetDescription>
        <SheetTitle className="flex items-center gap-2">{p.label} <VariantBadge variant={p.variant} /></SheetTitle>
        {p.nuance && <p className="text-sm text-muted-foreground">{p.nuance}</p>}
      </SheetHeader>
      <DetailList items={[
        ["Hardware", p.hardware],
        ["Nodes", p.nodeCount],
        ["Node spec", nodeSpec(p)],
        ["Allocation", p.exclusiveNode && "whole node per job"],
        ["Per job", p.jobLimits && <>≤ {limitText(p)}<div className="text-xs text-muted-foreground">{p.jobLimits}</div></>],
        ["Defaults", p.defaults || null],
        ["Per GPU", p.billedPer !== "core" && <>{short(p.nodeShareCoresPerGpu, 1)} cores · {short(p.nodeShareMemGiBPerGpu, 1)} GiB<div className="text-xs text-muted-foreground">{gpuBillingNote(p)}</div></>],
        [`Weights (${unit})`, <Weights p={p} />],
        ["SUs / resource-hr", <>{short(p.unitsPerBilledHour, 3)} <span className="text-xs text-muted-foreground">/ {p.billedPer}-h</span></>],
        ["Usage factor", p.usageFactor !== 1 && `×${p.usageFactor}`],
        ["Credits / resource-hr", p.creditsPerBilledHour != null ? fmt(p.creditsPerBilledHour) : "no ACCESS rate"],
        ["Credits / unit", p.creditsPerUnit],
        ["Formula check", <FormulaCheck p={p} />],
      ]} />
    </>
  )
}

export function BillingReference() {
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Billing Formula</CardTitle>
          <CardDescription>Checked against our past jobs.</CardDescription>
        </CardHeader>
        <CardContent>
          {/* Results and symbols beside the terms on wide cards; stacked on narrow ones, where each block scrolls on its own. */}
          <div className="@container">
            <div className="grid gap-x-10 gap-y-4 text-sm @4xl:grid-cols-[auto_auto] @4xl:justify-start [&_.katex-display]:my-0 [&_.katex-display>.katex]:pl-0! [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:pr-1">
              <div className="grid min-w-0 content-start gap-3">
                <div dangerouslySetInnerHTML={{ __html: results }} />
                <p className="text-muted-foreground">where</p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  {symbols.map(([sym, meaning]) => <div key={meaning} className="contents"><dt className="whitespace-nowrap" dangerouslySetInnerHTML={{ __html: sym }} /><dd className="text-muted-foreground">{meaning}</dd></div>)}
                </dl>
              </div>
              <div className="grid min-w-0 content-start gap-4">
                <div dangerouslySetInnerHTML={{ __html: terms }} />
                <div dangerouslySetInnerHTML={{ __html: fits }} />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Sources</CardTitle></CardHeader>
        <CardContent>
          <ul className="grid gap-1 text-sm">
            {resources.filter(r => r.doc_url).map(r => (
              <li key={r.cluster}>{r.site}: <a className="underline break-all" href={r.doc_url} target="_blank" rel="noreferrer">{r.doc_url}</a></li>
            ))}
            {Object.keys(notes).map(c => <li key={c}>{sites.find(([, cl]) => cl === c)?.[0] ?? c}: maintainers' note (data/notes/{c}.md)</li>)}
            <li>
              ACCESS Credit Exchange Calculator: <a className="underline break-all" href="https://allocations.access-ci.org/exchange_calculator" target="_blank" rel="noreferrer">allocations.access-ci.org/exchange_calculator</a>
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
