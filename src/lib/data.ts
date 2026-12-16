// Loads data/*.csv at build time and joins annotation, per-cluster and per-resource values onto each billing.csv row.
import annotationsCsv from "../../data/annotations.csv?raw"
import billingCsv from "../../data/billing.csv?raw"
import clustersCsv from "../../data/clusters.csv?raw"
import jobsCsv from "../../data/jobs.csv?raw"
import ratesCsv from "../../data/rates.csv?raw"
import resourcesCsv from "../../data/resources.csv?raw"
import nodeProbesCsv from "../../data/node_probes.csv?raw"
import nodeTypesCsv from "../../data/node_types.csv?raw"
import statedRatesCsv from "../../data/stated_rates.csv?raw"

type Row = Record<string, string>

function parseCsv(text: string): Row[] {
  const rows: string[][] = []
  let row: string[] = [], value = "", quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { value += '"'; i++ } else quoted = false }
      else value += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") { row.push(value); value = "" }
    else if (ch === "\n") { row.push(value); rows.push(row); row = []; value = "" }
    else if (ch !== "\r") value += ch
  }
  if (value || row.length) { row.push(value); rows.push(row) }
  const header = rows.shift()!
  return rows.map(r => Object.fromEntries(header.map((k, i) => [k, r[i] ?? ""])))
}

const num = (s: string | undefined) => (s ? +s : 0)

/** Expands a Slurm hostlist such as "cn[001-003,7],gpu01" into host names. */
const hosts = (list: string) => (list.match(/[^,[]+(\[[^\]]*\])?/g) ?? []).flatMap(h => {
  const [, prefix, ranges] = h.match(/^(.*)\[(.*)\]$/) ?? [, h, ""]
  if (!ranges) return [h]
  return ranges.split(",").flatMap(r => {
    const [a, b = a] = r.split("-")
    return Array.from({ length: +b - +a + 1 }, (_, i) => prefix + String(+a + i).padStart(a.length, "0"))
  })
})

export const resources = parseCsv(resourcesCsv) // hand-kept, one row per cluster
export const nodeProbes = parseCsv(nodeProbesCsv) // lscpu and nvidia-smi/rocm-smi run in a job on one node per node type
const settings = parseCsv(clustersCsv)
export const jobs = parseCsv(jobsCsv)
const annotations = parseCsv(annotationsCsv)
const rates = parseCsv(ratesCsv)
const statedRates = parseCsv(statedRatesCsv) // rates a resource's operators state where ACCESS publishes none
/** Operator notes by cluster, from data/notes/<cluster>.md. */
export const notes: Record<string, string> = Object.fromEntries(Object.entries(
  import.meta.glob("../../data/notes/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>,
).map(([path, text]) => [path.split("/").pop()!.replace(/\.md$/, ""), text]))
const billing = parseCsv(billingCsv)

export const setting = (cluster: string, key: string) =>
  settings.filter(r => r.cluster === cluster && r.key === key).map(r => r.value)

export interface Partition {
  cluster: string
  partition: string
  label: string
  site: string
  variant: string
  billedPer: "GPU" | "core" // the resource one unit-hour is quoted per
  hardware: string // GPU model, or "CPU" for partitions billed per core
  nodeCount: number
  nodes: string[]
  nodeFeatures: string[] // Slurm node features of the node group, e.g. zen3, lustre
  maxHours: number // tighter of partition MaxTime and partition QOS MaxWall; Infinity when neither caps it
  gpusPerNode: number
  coresPerNode: number
  memPerNodeGiB: number
  tresBillingWeights: string
  weights: { gpu: number; cpu: number; memPerGiB: number; node: number }
  combine: "max" | "sum"
  exclusiveNode: boolean
  statedUnitsPerGpuHour: number | null // operator-stated charge that replaces Slurm billing
  freeCoresPerGpu: number | null
  freeMemGiBPerGpu: number | null
  nodeShareCoresPerGpu: number
  nodeShareMemGiBPerGpu: number
  defaults: string
  maxMemGiBPerCpu: number // MaxMemPerCPU: memory beyond it per core allocates more cores; 0 when unset
  maxPerJob: { nodes: number; gpus: number; cores: number; memGiB: number } // Infinity when unlimited
  jobLimits: string // where maxPerJob comes from: partition MaxNodes and QOS MaxTRES
  usageFactor: number // QOS UsageFactor, from billing.csv
  billingPerUnitHour: number
  unit: string
  creditsPerUnit: number | null
  unitsPerBilledHour: number // per GPU-hour or core-hour
  creditsPerBilledHour: number | null
  nuance: string
}

/** Value from "feature=v;..." for the node group's features, or a bare value for every group; null when unset. */
function byFeature(spec: string | undefined, features: string) {
  if (!spec) return null
  if (!spec.includes("=")) return +spec
  const hit = spec.split(";").map(x => x.split("=")).find(([feature]) => features.split(",").includes(feature))
  return hit ? +hit[1] : null
}

/** Names a node group within its partition by whichever of hardware, node memory or node features tells the groups apart. */
function groupSuffix(b: Row, siblings: Row[], hardware: string) {
  if (siblings.length < 2) return ""
  const differs = (k: string) => new Set(siblings.map(x => x[k])).size > 1
  const gib = +b.usable_mem_gib_per_node
  const shared = siblings.map(x => new Set(x.node_features.split(","))).reduce((a, s) => new Set([...a].filter(f => s.has(f))))
  const parts = [
    differs("gpu_type") && hardware,
    differs("usable_mem_gib_per_node") && (gib >= 1000 ? `${Math.round(gib / 1024)} TiB` : `${Math.round(gib)} GiB`),
    !differs("gpu_type") && !differs("usable_mem_gib_per_node") && b.node_features.split(",").filter(f => !shared.has(f)).join(","),
  ].filter(Boolean)
  return parts.length ? ` (${parts.join(", ")})` : ""
}

const variantOrder: Record<string, number> = { batch: 0, interactive: 1, preempt: 2, debug: 3, restricted: 4, unannotated: 5 }

export const partitions: Partition[] = billing.map((b): Partition => {
  const a: Row = annotations.find(x => x.cluster === b.cluster && x.partition === b.partition && (x.gpu_type === "" || x.gpu_type === b.gpu_type)) ?? {}
  const s: Row = resources.find(x => x.cluster === b.cluster) ?? {}
  const stated = byFeature(a.stated_units_per_gpu_hour, b.node_features)
  const r = (stated != null ? statedRates : rates).find(x => x.access_resource === a.access_resource)
  const billedPer = b.billed_per === "GPU" ? "GPU" : "core"
  const hardware = billedPer === "core" ? "CPU" : a.gpu || b.gpu_type.replace(/^nvidia_/, "").toUpperCase() // Slurm GRES type, e.g. nvidia_a100 -> A100
  const scale = num(s.billing_per_unit_hour) || 1
  const creditsPerUnit = r?.credits_per_unit ? +r.credits_per_unit : null
  const unitsPerBilledHour = stated ?? num(billedPer === "GPU" ? b.w_gpu : b.w_cpu) / scale
  const siblings = billing.filter(x => x.cluster === b.cluster && x.partition === b.partition)
  return {
    cluster: b.cluster,
    partition: b.partition,
    label: b.partition + groupSuffix(b, siblings, hardware),
    site: s.site || b.cluster,
    variant: a.variant || "unannotated",
    billedPer,
    hardware,
    nodeCount: +b.node_count,
    maxHours: b.max_hours === "" ? Infinity : +b.max_hours,
    nodes: hosts(b.nodes),
    nodeFeatures: b.node_features ? b.node_features.split(",") : [],
    gpusPerNode: +b.gpus_per_node,
    coresPerNode: +b.cores_per_node,
    memPerNodeGiB: +b.usable_mem_gib_per_node,
    tresBillingWeights: b.tres_billing_weights,
    weights: { gpu: num(b.w_gpu), cpu: num(b.w_cpu), memPerGiB: num(b.w_mem_per_gib), node: num(b.w_node) },
    combine: b.combine === "max" ? "max" : "sum",
    exclusiveNode: b.exclusive_node === "yes",
    statedUnitsPerGpuHour: stated,
    freeCoresPerGpu: b.free_cores_per_gpu ? +b.free_cores_per_gpu : null,
    freeMemGiBPerGpu: b.free_mem_gib_per_gpu ? +b.free_mem_gib_per_gpu : null,
    nodeShareCoresPerGpu: +b.node_share_cores_per_gpu,
    nodeShareMemGiBPerGpu: +b.node_share_mem_gib_per_gpu,
    defaults: b.defaults,
    maxMemGiBPerCpu: num(b.max_mem_per_cpu_gib),
    maxPerJob: {
      nodes: num(b.max_nodes_per_job) || Infinity, gpus: num(b.max_gpus_per_job) || Infinity,
      cores: num(b.max_cores_per_job) || Infinity, memGiB: num(b.max_mem_gib_per_job) || Infinity,
    },
    jobLimits: b.job_limits,
    usageFactor: b.usage_factor === "" ? 1 : +b.usage_factor,
    billingPerUnitHour: scale,
    unit: stated != null ? r?.unit ?? "" : s.unit ?? "",
    creditsPerUnit,
    unitsPerBilledHour,
    creditsPerBilledHour: creditsPerUnit && unitsPerBilledHour ? unitsPerBilledHour * creditsPerUnit : null,
    nuance: a.nuance ?? "",
  }
})
  // Near-zero weights mark staff-only partitions that refused our test jobs, so their billing is unverified.
  .filter(p => p.unitsPerBilledHour >= 1e-3)
  .sort((x, y) => x.site.localeCompare(y.site) || (variantOrder[x.variant] ?? 9) - (variantOrder[y.variant] ?? 9) || (x.label < y.label ? -1 : x.label > y.label ? 1 : 0))

/** Nodes of one hardware type, as Slurm reports them: every GPU type with its count, cores and allocatable memory. */
export type NodeType = { cluster: string; gpus: { type: string; count: number }[]; cores: number; memGiB: number; nodes: Set<string> }
export const nodeTypes: NodeType[] = parseCsv(nodeTypesCsv).map(r => ({
  cluster: r.cluster,
  gpus: [...r.gres.matchAll(/gpu:(?:([\w.]+):)?(\d+)/g)].map(m => ({ type: m[1] ?? "", count: +m[2] })),
  cores: +r.cores,
  memGiB: +r.mem_mib / 1024,
  nodes: new Set(hosts(r.nodes)),
}))

export const readAt = (cluster: string) => setting(cluster, "read_at")[0] ?? ""
export const readDates = [...new Set(settings.filter(r => r.key === "read_at").map(r => r.value.slice(0, 10)))].join(", ")
export const ratesCapturedAt = [...new Set(rates.map(r => r.captured_at))].join(", ")
