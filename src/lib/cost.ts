// Slurm billing for a job on a partition: the requested allocation, then weighted TRES combined by max or sum.
import { jobs, type Partition } from "./data"

export type Binding = "GPU" | "cores" | "memory" | "node"

export function bill(p: Partition, gpus: number, cores: number, memGiB: number, nodes: number) {
  const terms: Record<Binding, number> = {
    GPU: p.weights.gpu * gpus, cores: p.weights.cpu * cores, memory: p.weights.memPerGiB * memGiB, node: p.weights.node * nodes,
  }
  const values = Object.values(terms)
  const billing = Math.floor((p.combine === "max" ? Math.max(...values) : values.reduce((a, x) => a + x, 0)) + 1e-9)
  const binding = (Object.keys(terms) as Binding[]).reduce((a, k) => (terms[k] > terms[a] * (1 + 1e-6) + 1e-3 ? k : a), "GPU" as Binding)
  return { billing, binding }
}

export interface JobRequest { gpus: number; cores: number; memGiB: number; hours?: number }

export interface Estimate {
  partition: Partition
  nodes: number
  gpus: number
  cores: number
  memGiB: number
  fits: boolean
  billing: number
  binding: Binding
  gpuEquivalents: number | null
  unitsPerHour: number
  creditsPerHour: number | null
}

/** A job with GPUs runs on partitions billed per GPU; a job without runs on partitions billed per core. */
export function estimate(p: Partition, job: JobRequest): Estimate {
  const gpuJob = job.gpus > 0
  const nodes = gpuJob ? Math.ceil(job.gpus / (p.gpusPerNode || 1)) // || 1: CPU partitions are rejected by fits below
    : Math.max(1, Math.ceil(job.cores / p.coresPerNode), Math.ceil(job.memGiB / p.memPerNodeGiB - 1e-9))
  let cores = Math.max(job.cores, nodes)
  const memGiB = job.memGiB
  if (p.maxMemGiBPerCpu) cores = Math.max(cores, Math.ceil(memGiB / p.maxMemGiBPerCpu - 1e-9))
  const gpus = p.exclusiveNode ? nodes * p.gpusPerNode : job.gpus
  if (p.exclusiveNode) cores = nodes * p.coresPerNode
  const max = p.maxPerJob
  const fits = gpuJob === (p.billedPer === "GPU") && nodes <= Math.min(p.nodeCount, max.nodes) && job.gpus <= max.gpus && cores <= Math.min(nodes * p.coresPerNode, max.cores)
    && memGiB <= Math.min(nodes * p.memPerNodeGiB, max.memGiB) + 1e-9 && (job.hours ?? 0) <= p.maxHours
  const slurm = bill(p, gpus, cores, memGiB, nodes)
  const { billing } = slurm
  const stated = p.statedUnitsPerGpuHour
  const binding: Binding = stated != null ? "GPU" : slurm.binding
  // Stated rates replace Slurm billing and its QOS usage factor.
  const unitsPerHour = stated != null ? gpus * stated : (billing * p.usageFactor) / p.billingPerUnitHour
  return {
    partition: p, nodes, gpus, cores, memGiB, fits, billing, binding, unitsPerHour,
    gpuEquivalents: p.weights.gpu ? billing / p.weights.gpu : null,
    creditsPerHour: p.creditsPerUnit != null ? unitsPerHour * p.creditsPerUnit : null,
  }
}

/**
 * Recorded billing of our past jobs on this partition against the current formula.
 * Slurm keeps no history of its weights: when mismatches stop and only matches follow, the weights changed after the last mismatching job's day,
 * so only later jobs are checked and the earlier ones are reported as billed under older weights.
 */
export function jobCheck(p: Partition) {
  const checks = jobs.filter(j => j.cluster === p.cluster && j.partition === p.partition).map(j => {
    const alloc = { gpus: +j.alloc_gpus, cores: +j.alloc_cores, memGiB: +j.alloc_mem_gib, nodes: +j.alloc_nodes }
    return { date: j.start_date, count: +j.count, alloc, recorded: +j.billing, predicted: bill(p, alloc.gpus, alloc.cores, alloc.memGiB, alloc.nodes).billing }
  }).sort((a, b) => a.date.localeCompare(b.date))
  const lastMismatch = checks.findLast(c => c.predicted !== c.recorded)
  const changedAfter = lastMismatch && checks.at(-1)!.date > lastMismatch.date ? lastMismatch.date : undefined
  const current = changedAfter ? checks.filter(c => c.date > changedAfter) : checks
  const sum = (cs: typeof checks) => cs.reduce((a, c) => a + c.count, 0)
  return {
    since: current[0]?.date, changedAfter, older: sum(checks) - sum(current),
    total: sum(current), matched: sum(current.filter(c => c.predicted === c.recorded)), mismatches: current.filter(c => c.predicted !== c.recorded),
  }
}
