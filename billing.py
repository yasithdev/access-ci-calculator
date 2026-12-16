"""Derive data/billing.csv from partitions.csv and clusters.csv: one row of Slurm billing values per partition × node group.

A row bills by GPU when its nodes have GPUs and its weights charge them (GRES or licence); otherwise it bills by core.

These values describe the cluster alone; job costs are computed from them in src/lib/cost.ts, never stored here.
Hand-kept values (resources.csv, annotations.csv) and ACCESS rates (rates.csv) are joined on in src/lib/data.ts.
"""
import csv, re
from pathlib import Path

from parse import exact, mem_gib

DATA = Path(__file__).parent / "data"
def read(name):
    with open(DATA / name) as f:
        return list(csv.DictReader(f))


fmt = lambda x, d=3: "" if x is None else f"{x:.{d}f}".rstrip("0").rstrip(".")  # display columns

parts, settings = read("partitions.csv"), read("clusters.csv")
mib_gib = lambda v: exact(mem_gib(v)) if v.isdigit() else ""


setting = lambda cluster, key: next((r["value"] for r in settings if r["cluster"] == cluster and r["key"] == key), "")


def cluster_job_defaults(cluster):
    v = setting(cluster, "JobDefaults")
    return dict(kv.split("=", 1) for kv in v.split(",") if "=" in kv)


def weights(spec):
    """TRESBillingWeights -> gpu, cpu, mem per GiB, node; licenses as 'name=w;...'."""
    w = {"gpu": 0.0, "cpu": 0.0, "mem": 0.0, "node": 0.0, "licenses": ""}
    lic = []
    for part in filter(None, spec.split(",")):
        k, v = part.split("=", 1)
        k = k.lower()
        if k in ("gres/gpu", "cpu", "node"):
            w[k.removeprefix("gres/")] = float(v)
        elif k == "mem":  # a weight per size unit, MiB unless suffixed: per GiB = weight ÷ (GiB in one unit)
            n, unit = re.fullmatch(r"([\d.]+)([KMGTP]?)", v).groups()
            w["mem"] = float(n) / mem_gib("1" + unit)
        elif k.startswith("license/"):
            lic.append(f"{k[8:]}={v}")
    w["licenses"] = ";".join(lic)
    return w


def cluster_qos(cluster):
    """QOS name -> (usage factor, MaxTRES, MaxWall) and the QOS our accounts can run under."""
    values = lambda key: [r["value"] for r in settings if r["cluster"] == cluster and r["key"] == key]
    qos = {q[0]: (float(q[1]), q[3], q[5] if len(q) > 5 else "") for q in (v.split("|") for v in values("qos"))}
    return qos, {name for v in values("account_qos") for name in v.split(",") if name}


def slurm_hours(t):
    """Slurm time "[D-]HH:MM:SS" or "MM:SS" in hours; None when blank or UNLIMITED."""
    m = re.fullmatch(r"(?:(\d+)-)?(\d+):(\d+)(?::(\d+))?", t or "")
    if not m:
        return None
    d, a, b, c = (int(x or 0) for x in m.groups())
    return d * 24 + (a + b / 60 + c / 3600 if m.group(4) else a / 60 + b / 3600)


def max_hours(p):
    """Longest run time: the tighter of the partition MaxTime and its QOS MaxWall; blank when neither caps it."""
    qos, _ = cluster_qos(p["cluster"])
    caps = [h for h in (slurm_hours(p["max_time"]), slurm_hours(qos.get(p["qos"], ("", "", ""))[2])) if h is not None]
    return exact(min(caps)) if caps else ""


def usage_factor(p):
    """The job QOS factor when all the user's QOS agree, else the partition QOS factor, else 1."""
    qos, account_qos = cluster_qos(p["cluster"])
    factors = {qos[q][0] for q in account_qos if q in qos}
    return factors.pop() if len(factors) == 1 else qos[p["qos"]][0] if p["qos"] in qos else 1.0


def job_limits(p):
    """Per-job caps: partition MaxNodes, then MaxTRES of the partition QOS and of the job QOS.

    The job QOS is the account QOS named <partition>-normal where one exists (Expanse's convention). Taking the tighter cap is conservative:
    Slurm lets the partition QOS override the job QOS unless OverPartQOS is set.
    """
    qos, account_qos = cluster_qos(p["cluster"])
    caps, sources = {}, []
    if p["max_nodes"]:
        caps["node"] = int(p["max_nodes"]); sources.append(f"MaxNodes={p['max_nodes']}")
    for name in dict.fromkeys([p["qos"], f"{p['partition']}-normal" if f"{p['partition']}-normal" in account_qos else ""]):
        maxtres = qos.get(name, (0, ""))[1]
        if not maxtres:
            continue
        sources.append(f"QOS {name} MaxTRES={maxtres}")
        for k, v in (x.split("=", 1) for x in maxtres.split(",")):
            v = mem_gib(v) if k == "mem" else float(v)
            caps[k] = min(caps.get(k, v), v)
    get = lambda k: exact(caps[k]) if k in caps else ""
    return {"max_nodes_per_job": get("node"), "max_gpus_per_job": get("gres/gpu"), "max_cores_per_job": get("cpu"),
            "max_mem_gib_per_job": get("mem"), "job_limits": "; ".join(sources)}


for p in parts:
    p["w"] = weights(p["tres_billing_weights"])
rows = []
for p in (p for p in parts if int(p["node_count"] or 0) and int(p["cores_per_node"] or 0)):
    mx = p["max_mem_per_node_mib"]
    node_gib = min(int(p["mem_per_node_mib"]), int(mx) if mx.isdigit() else 1 << 60) / 1024
    wg, wc, wm = p["w"]["gpu"], p["w"]["cpu"], p["w"]["mem"]
    jd = cluster_job_defaults(p["cluster"])  # partition values override cluster JobDefaults
    def_mem_gpu = p["def_mem_per_gpu_mib"] or jd.get("DefMemPerGPU", "")
    def_cpu_gpu = p["def_cpu_per_gpu"] or jd.get("DefCpuPerGPU", "")
    gpus = int(p["gpus_per_node"] or 0)
    per_gpu = gpus > 0 and bool(wg or p["w"]["licenses"])
    defaults = " ".join(f"{k}={p[c]}" for k, c in [
        ("DefMemPerGPU", "def_mem_per_gpu_mib"), ("DefCpuPerGPU", "def_cpu_per_gpu"), ("DefMemPerCPU", "def_mem_per_cpu_mib"),
        ("DefMemPerNode", "def_mem_per_node_mib"), ("MaxMemPerCPU", "max_mem_per_cpu_mib"), ("MaxMemPerNode", "max_mem_per_node_mib"),
        ("OverSubscribe", "oversubscribe")] if p[c] and p[c] != "UNLIMITED")
    rows.append({
        "cluster": p["cluster"], "partition": p["partition"], "billed_per": "GPU" if per_gpu else "core", "gpu_type": p["gpu_type"], "node_features": p["node_features"], "qos": p["qos"], "max_hours": max_hours(p), "node_count": p["node_count"], "nodes": p["nodes"],
        "gpus_per_node": gpus, "cores_per_node": p["cores_per_node"], "usable_mem_gib_per_node": exact(node_gib),
        "tres_billing_weights": p["tres_billing_weights"],
        "combine": "max" if "MAX_TRES" in setting(p["cluster"], "PriorityFlags") else "sum",  # how weighted TRES combine into billing
        "usage_factor": exact(usage_factor(p)),
        "w_gpu": exact(wg), "w_cpu": exact(wc), "w_mem_per_gib": exact(wm), "w_node": exact(p["w"]["node"]),
        "exclusive_node": p["exclusive_node"],
        "free_cores_per_gpu": fmt(wg / wc, 2) if per_gpu and wc else "",
        "free_mem_gib_per_gpu": fmt(wg / wm, 2) if per_gpu and wm else "",
        "node_share_cores_per_gpu": fmt(int(p["cores_per_node"]) / gpus, 1) if per_gpu else "",
        "node_share_mem_gib_per_gpu": fmt(node_gib / gpus, 1) if per_gpu else "",
        "defaults": defaults, "def_mem_per_gpu_gib": mib_gib(def_mem_gpu), "def_cpu_per_gpu": def_cpu_gpu,
        "def_mem_per_cpu_gib": mib_gib(p["def_mem_per_cpu_mib"]), "def_mem_per_node_gib": mib_gib(p["def_mem_per_node_mib"]),
        "max_mem_per_cpu_gib": mib_gib(p["max_mem_per_cpu_mib"]),
        **job_limits(p),
    })

with open(DATA / "billing.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)
print(len(rows), "billing rows")
