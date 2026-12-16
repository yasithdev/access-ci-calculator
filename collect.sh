#!/bin/bash
# collect.sh: run remote.sh read-only on every reachable cluster; writes raw/<cluster>.txt.
cd "$(dirname "$0")"
O=(-o BatchMode=yes -o ConnectTimeout=20)
run() { ssh "${O[@]}" "$@" < remote.sh; }
for c in deltaai delta expanse anvil; do run "scigap-$c" 'bash -s' > "raw/$c.txt" & done
run nexus-prod-login "sudo -n su - yasith -c 'bash -s'" > raw/nexus.txt &
wait
# Nexus job_submit.lua (admin-only file) shows whether licenses are attached.
ssh "${O[@]}" nexus-prod-login 'sudo -n cat /storage/slurm/conf/job_submit.lua' > raw/nexus-job_submit.lua
wc -l raw/*
