# access-calculator

Job cost calculator for ACCESS clusters (GPU and CPU partitions), built from read-only Slurm snapshots.

| Step | Command | Output |
|---|---|---|
| Read clusters | `./collect.sh` | `raw/<cluster>.txt`, `raw/nexus-job_submit.lua` |
| Parse | `python3 parse.py` | `data/partitions.csv`, `data/jobs.csv`, `data/clusters.csv`, `data/node_types.csv` |
| Rates | `python3 fetch_rates.py` | `data/rates.csv` |
| Hand-kept | edit `data/resources.csv`, `data/annotations.csv`, `data/stated_rates.csv`, `data/node_probes.csv`, `data/notes/<cluster>.md` | per cluster: institution, site, arch, docs, billing per SU-hour with evidence; per partition: variant, ACCESS resource, notes; operator-stated rates and their source notes; per node type: CPU and GPU from `lscpu` and `nvidia-smi`/`rocm-smi` run in a short job on one node |
| Billing values | `python3 billing.py` | `data/billing.csv`: per-partition billing values, independent of any job |
| Web app | `bun install && bun run dev` | React app in `src/`; imports `data/*.csv` at build time |

`src/lib/data.ts` joins `resources.csv`, `annotations.csv`, `rates.csv` and `stated_rates.csv` onto `billing.csv`; `jobs.csv` feeds the formula check; `src/lib/cost.ts` holds the billing formula. Pushes to `main` deploy to GitHub Pages via `.github/workflows/pages.yml`. `collect.sh` expects the SSH aliases `scigap-deltaai`, `scigap-delta`, `scigap-expanse`, `scigap-anvil` and `nexus-prod-login`, with host keys already accepted (`BatchMode=yes` fails on unknown keys).

Coverage: `scigap-deltaai`, `scigap-delta`, `scigap-expanse` and `scigap-anvil` are read; Nexus is read as yasith via `nexus-prod-login`. Skipped: `scigap-gkeyll` and `scigap-backend` (virtual clusters). Not reachable: `scigap-stampede3` (TACC token required), `scigap-bridges2` (connection closed before authentication).

`proposals/` holds drafts for cluster operators, e.g. `proposals/nexus-billing.md`.
