"""Parse raw/<cluster>.txt (output of remote.sh) into data/*.csv.

partitions.csv  one row per partition × node group (sinfo)
jobs.csv        own past jobs: allocated GPUs, cores, memory, nodes and recorded billing (sacct), counted per start day
clusters.csv    cluster-wide settings, snapshot time, licenses, QOS usage factors; no account names, balances or users
node_types.csv  one row per node hardware type (sinfo): all GPU types, cores, memory, CPU layout, nodes
"""
import csv, re, sys
from pathlib import Path

ROOT = Path(__file__).parent
RAW, DATA = ROOT / "raw", ROOT / "data"


def sections(text):
    out, name = {}, None
    for line in text.splitlines():
        if line.startswith("### "):
            name = line[4:].strip()
            out[name] = []
        elif name and line.strip():
            out[name].append(line)
    return out


def kv(line):
    return dict(re.findall(r"(\S+?)=(\S*)", line))


exact = lambda x: f"{x:g}" if x == int(x) else repr(x)  # numbers without rounding


def mem_gib(v):
    """Slurm size -> GiB; a bare number is MiB."""
    n, unit = re.fullmatch(r"([\d.]+)([KMGTP]?)", v).groups()  # fails loudly on a format it does not know
    return float(n) * {"K": 1 / 1024**2, "M": 1 / 1024, "G": 1, "T": 1024, "P": 1024**2}[unit or "M"]


def parse(cluster, text):
    s = sections(text)
    cfg = {l.split("=", 1)[0].strip(): l.split("=", 1)[1].strip() for l in s.get("config", [])}
    name = cfg.get("ClusterName", cluster)
    nodes = {}  # partition -> {(gres, cpus, mem): [count, features, nodelists]}; socket maps (S:..) merged
    for l in s.get("nodes", []):
        p, gres, cpus, mem, count, feat, nl = l.split("|")
        g = nodes.setdefault(p.rstrip("*"), {}).setdefault((re.sub(r"\(S:[^)]*\)", "", gres), cpus, mem), [0, feat, []])
        g[0] += int(count); g[2].append(nl)
    rows = []
    for l in s.get("partitions", []):
        p = kv(l)
        jd = dict(x.split("=", 1) for x in p.get("JobDefaults", "").split(",") if "=" in x)
        ex = p.get("Exclusive", "NO")
        common = {"cluster": name, "partition": p["PartitionName"], "state": p.get("State", ""), "qos": p.get("QoS", ""),
                  "exclusive_node": "yes" if p.get("OverSubscribe") == "EXCLUSIVE" or ex in ("YES", "NODE") else "no",
                  "oversubscribe": p.get("OverSubscribe", ""),
                  "max_nodes": "" if p.get("MaxNodes", "UNLIMITED") == "UNLIMITED" else p["MaxNodes"],
                  "def_mem_per_gpu_mib": jd.get("DefMemPerGPU", ""), "def_cpu_per_gpu": jd.get("DefCpuPerGPU", ""),
                  "def_mem_per_cpu_mib": p.get("DefMemPerCPU", ""), "def_mem_per_node_mib": p.get("DefMemPerNode", ""),
                  "max_mem_per_cpu_mib": p.get("MaxMemPerCPU", ""), "max_mem_per_node_mib": p.get("MaxMemPerNode", ""),
                  "tres_billing_weights": p.get("TRESBillingWeights", ""),
                  "partition_tres": p.get("TRES", ""), "max_time": p.get("MaxTime", "")}
        groups = nodes.get(p["PartitionName"]) or {("", "", ""): [0, "", []]}
        for (gres, cpus, mem), (count, feat, nl) in groups.items():
            m = re.match(r"gpu:(?:(\w[\w.]*?):)?(\d+)", gres)
            rows.append({**common, "gpu_type": (m.group(1) or "gpu") if m else "", "gpus_per_node": m.group(2) if m else "0",
                         "cores_per_node": cpus, "mem_per_node_mib": mem, "node_count": count,
                         "node_features": feat, "nodes": ",".join(nl)})
    counts = {}  # (start day, partition, gpus, cores, mem GiB, nodes, billing) -> jobs; request and end state are not needed
    for l in s.get("jobs", []):
        n, rest = l.strip().split(" ", 1)
        part, _req, alloc, _state, start = rest.split("|")
        t = kv(alloc.replace(",", " "))
        key = (start[:10], part, t.get("gres/gpu", "0"), t.get("cpu", "0"), exact(mem_gib(t["mem"])) if "mem" in t else "0",
               t.get("node", "0"), t.get("billing", "0"))
        counts[key] = counts.get(key, 0) + int(n)
    jobs = [{"cluster": name, "count": c, **dict(zip(("start_date", "partition", "alloc_gpus", "alloc_cores", "alloc_mem_gib", "alloc_nodes", "billing"), k))}
            for k, c in sorted(counts.items())]
    conf = [{"cluster": name, "key": k, "value": v}
            for k, v in [("read_at", s["read_at"][0]), *cfg.items()]]
    conf += [{"cluster": name, "key": "license", "value": l} for l in s.get("licenses", [])
             if l.startswith("LicenseName")]
    conf += [{"cluster": name, "key": "qos", "value": l} for l in s.get("qos", [])]
    conf += [{"cluster": name, "key": "account_qos", "value": l} for l in s.get("account_qos", [])]
    types = {}  # (gres, cores, mem, sockets, cores per socket) -> nodelists; socket maps (S:..) merged
    for l in s.get("node_types", []):
        gres, cpus, mem, sockets, cps, nl = l.split("|")
        types.setdefault((re.sub(r"\(S:[^)]*\)", "", gres), cpus, mem, sockets, cps), []).append(nl)
    node_types = [{"cluster": name, "gres": g, "cores": c, "mem_mib": m, "sockets": so, "cores_per_socket": cs, "nodes": ",".join(nl)}
                  for (g, c, m, so, cs), nl in types.items()]
    return rows, jobs, conf, node_types


def write(name, rows):
    with open(DATA / name, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    P, J, C, N = [], [], [], []
    for f in sorted(RAW.glob("*.txt")):
        p, j, c, n = parse(f.stem, f.read_text())
        P += p; J += j; C += c; N += n
    DATA.mkdir(exist_ok=True)
    write("partitions.csv", P); write("jobs.csv", J); write("clusters.csv", C); write("node_types.csv", N)
    print(len(P), "partition rows,", len(J), "job rows,", len(C), "settings", file=sys.stderr)
