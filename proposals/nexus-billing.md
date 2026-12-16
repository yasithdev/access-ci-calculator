# Nexus billing: proposal to enforce the stated SU rates

Draft for the Nexus maintainers, 2026-12-14. Based on a read-only snapshot of Slurm 26.05.4 on `nexus-prod-login` (`raw/nexus.txt`, `raw/nexus-job_submit.lua`) and our own past jobs (`data/jobs.csv`).

## Stated rates

From the maintainers (`data/notes/nexus.md`): 1000 ACCESS credits = 10 SU.

| Node type | Per GPU | SU per GPU-hour |
|---|---|---|
| RTX Pro, 1 TB | 1 GPU, 16 CPU, 128 GB | 1/1.2 |
| RTX Pro, 2 TB | 1 GPU, 16 CPU, 256 GB | 1 |
| DGX-B200 | 1 GPU | 2.5 |

## What Slurm enforces today

| Item | Current config | Effect |
|---|---|---|
| RTX Pro charge | `TRESBillingWeights=License/rtx_lo=20,License/rtx_hi=30`; `job_submit.lua` attaches no license | Billing 0 on all 402 of our own RTX Pro jobs (414 across all users, Sep 1–Dec 13 2026); `rtx_lo` and `rtx_hi` show `Used=0` |
| RTX Pro ratio | 20 : 30 = 0.67, if `rtx_lo` is meant for 1 TB nodes and `rtx_hi` for 2 TB (`rtx_lo` has 304 units, enough for all 38 nodes, so this is unconfirmed) | Stated 1/1.2 : 1 = 0.83 |
| B200 charge | `TRESBillingWeights=gres/GPU=50`, `Exclusive=NODE` | 400 per node-hour (333 jobs); 50 : 30 = 1.67× RTX 2 TB, stated 2.5× |
| Per-GPU bundle | No CPU or memory weight; `PriorityFlags` unset (sum); `DefCpuPerGPU=16` is a default only | A 1-GPU job can take more cores and memory at no extra charge |
| Balance | QOS `gpu-rtxpro`, `gpu-b200`, `cpu-int`, `normal` have no `GrpTRESMins` | No SU allocation can run out |
| `cpu-int` | `TRESBillingWeights=CPU=1` | No stated SU rate |

No single billing-per-SU scale fits all three GPU types today: B200 50/2.5 = 20, RTX 2 TB 30/1 = 30, RTX 1 TB 20/(1/1.2) = 24.

## Proposal

### 1. One scale: 60 billing per SU-hour

| Node type | GPU weight | CPU weight (GPU ÷ 16) | Mem weight per GiB (GPU ÷ bundle) |
|---|---|---|---|
| RTX Pro, 1 TB | 50 | 3.125 | 0.390625 (128 GiB) |
| RTX Pro, 2 TB | 60 | 3.75 | 0.234375 (256 GiB) |
| B200 | 150 | — (whole node) | — (whole node) |

1 SU = 60 billing-hours = 3600 billing-minutes. A whole B200 node bills 8 × 150 = 1200 per hour = 20 SU per hour.

### 2. Bill the largest resource, not the sum

```
PriorityFlags=MAX_TRES
```

A job then pays for the larger of its GPUs, its cores ÷ 16 per GPU, or its memory ÷ the bundle. Within the bundle, it pays for the GPU only.

### 3. Split RTX Pro by node type

`TRESBillingWeights` is set per partition, and both node types report GRES `gpu:rtx_pro`. Two partitions give each type its own weights. Scripts that use `-p gpu-rtxpro` must change, or `gpu-rtxpro` can stay as an alias over both node types with one set of weights.

```
PartitionName=gpu-rtxpro-1tb Nodes=atl1-1-01-009-34-0,atl1-1-01-010-34-0,atl1-1-01-011-34-0,atl1-1-01-014-34-0,atl1-1-01-015-34-0,atl1-1-01-016-34-0 QoS=gpu-rtxpro OverSubscribe=FORCE:1 \
  JobDefaults=DefCpuPerGPU=16 DefMemPerCPU=4096 TRESBillingWeights="GRES/gpu=50,CPU=3.125,Mem=0.390625G"
PartitionName=gpu-rtxpro-2tb Nodes=atl1-1-01-007-2-0,atl1-1-01-007-7-0,atl1-1-01-007-12-0,atl1-1-01-007-17-0,atl1-1-01-007-22-0,atl1-1-01-007-27-0,atl1-1-01-009-24-0,atl1-1-01-009-29-0,atl1-1-01-010-24-0,atl1-1-01-010-29-0,atl1-1-01-011-24-0,atl1-1-01-011-29-0,atl1-1-01-012-2-0,atl1-1-01-012-7-0,atl1-1-01-012-12-0,atl1-1-01-012-17-0,atl1-1-01-012-22-0,atl1-1-01-013-2-0,atl1-1-01-013-7-0,atl1-1-01-013-12-0,atl1-1-01-013-17-0,atl1-1-01-014-24-0,atl1-1-01-014-29-0,atl1-1-01-015-24-0,atl1-1-01-015-29-0,atl1-1-01-016-24-0,atl1-1-01-016-29-0,atl1-1-01-017-24-0,atl1-1-01-017-29-0,atl1-1-01-017-34-0,atl1-1-01-018-24-0,atl1-1-01-018-29-0 QoS=gpu-rtxpro OverSubscribe=FORCE:1 \
  JobDefaults=DefCpuPerGPU=16 DefMemPerCPU=4096 TRESBillingWeights="GRES/gpu=60,CPU=3.75,Mem=0.234375G"
PartitionName=gpu-b200 ... TRESBillingWeights="GRES/gpu=150"
```

Alternative: keep one partition and give the node types distinct GRES types in `gres.conf` (e.g. `rtx_pro_1tb`, `rtx_pro_2tb`), weighted as `GRES/gpu:rtx_pro_1tb=50,GRES/gpu:rtx_pro_2tb=60`. CPU and memory weights would then be shared across both types, so the bundle can be exact for only one of them. The new types must also be added to `AccountingStorageTRES`, which lists only `gres/gpu:b200` and `gres/gpu:rtx_pro` today.

Remove the unused `rtx_lo` and `rtx_hi` licences and their `PriorityWeightTRES` entries.

### 4. Enforce SU balances

Give each allocation a QOS with a billing cap, as Delta does (`<account>-delta-gpu` QOS with `GrpTRESMins=billing=…`, `Flags=NoDecay,UsageFactorSafe`):

```
sacctmgr add qos <account>-nexus Flags=NoDecay,UsageFactorSafe GrpTRESMins=billing=<SUs × 3600>
sacctmgr modify user where name=<user> account=<account> set qos+=<account>-nexus defaultqos=<account>-nexus
```

Example: 1000 credits = 10 SU, which gives `GrpTRESMins=billing=36000`. `AccountingStorageEnforce` already includes `limits,qos,safe`, so jobs that would overrun the cap are held. The cap only applies to jobs that run under that QOS, hence `defaultqos`: associations default to `normal` today. A QOS cap is shared by every user of the QOS.

### 5. Verify

Run one short job per case. Check `sacct -X -o AllocTRES` billing against this table (1 SU = 60 billing for one hour):

| Job | Expected billing per hour |
|---|---|
| RTX 1 TB, 1 GPU, defaults | 50 |
| RTX 2 TB, 1 GPU, defaults | 60 |
| RTX 2 TB, 1 GPU, 32 cores | 120 (cores bind) |
| B200, any request | 1200 |

The calculator (https://yasith.dev/access-ci-calculator/#nexus) checks every past job against the live weights after the next snapshot.

## Open questions

1. Is "128 GB" / "256 GB" meant as GiB? The memory weights above assume GiB. Usable memory per GPU is below both bundles: 125.9 GiB on 1 TB nodes, 251.8 GiB on 2 TB nodes.
2. Should B200 stay node-exclusive? Every job is billed 8 GPUs, which is 20 SU per hour. 11.4% of B200 GPU-hours, Sep 1–Dec 13 2026, were allocated but not requested.
3. What is the SU rate for `cpu-int` (per core-hour)?
4. Is "1000 access credits == 10 Nexus SUs" correct, i.e. 100 credits per SU? It prices an RTX Pro GPU-hour at 100 credits, 1.5× a Delta A100 (66.7), and a whole B200 node at 2000 credits per hour. If 100 SUs was meant, every Nexus price drops tenfold.
5. Should usage reset per allocation period (`PriorityUsageResetPeriod`) or only when the QOS cap is raised?
