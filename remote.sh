# Read-only Slurm billing snapshot; runs on a cluster login node. Each section starts with "### <name>".
export PATH=/opt/slurm/current/bin:$PATH
echo "### read_at"; date -u +%FT%TZ
echo "### config"; scontrol show config | grep -E '^(ClusterName|SLURM_VERSION|PriorityFlags|PriorityWeightTRES|AccountingStorageTRES|AccountingStorageEnforce|JobSubmitPlugins|SelectTypeParameters|JobDefaults|DefMemPerCPU|DefMemPerNode|MaxMemPerNode|Licenses) '
echo "### partitions"; scontrol -o show partition
echo "### nodes"; sinfo -h -o '%P|%G|%c|%m|%D|%f|%N'
echo "### node_types"; sinfo -e -h -o '%G|%c|%m|%X|%Y|%N'  # nodes grouped by hardware alone: GPUs, cores, memory, sockets x cores
echo "### licenses"; scontrol -o show lic
echo "### qos"  # partition QOS and every QOS our accounts can use: UsageFactor multiplies charged usage
q=$( (scontrol -o show partition | grep -o 'QoS=[^ ]*' | cut -d= -f2; sacctmgr -nP show assoc user=$USER format=qos | tr ',' '\n') | grep -v -e N/A -e '^$' | sort -u | paste -sd,)
# An allocation QOS carries an account's budget (GrpTRESMins) and is named after it: private, so never printed.
qos=$([ -n "$q" ] && sacctmgr -nP show qos "$q" format=name,usagefactor,grptresmins,maxtres,flags,maxwall)
echo "$qos" | awk -F'|' 'NF && $3 == ""'
echo "### account_qos"  # QOS names only: account names stay private
sacctmgr -nP show assoc user=$USER format=qos | tr ',' '\n' | grep -vxF "$(echo "$qos" | awk -F'|' '$3 != "" {print $1}')" | grep . | sort -u | paste -sd,
echo "### jobs"
f='partition,reqtres,alloctres,state,start'
{ if ! sacct -X -nP -S 2025-01-01 -o $f 2>/dev/null; then
    for i in $(seq 0 12); do  # clusters that cap the range: 30-day windows over a year
      sacct -X -nP -S "$(date -d "-$(( (i+1)*29 )) days" +%F)" -E "$(date -d "$(( i ? -i*29 : 1 )) days" +%F)" -o $f
    done
  fi; } | awk -F'|' '$3 != ""' | sed 's/ by [0-9]*//' | sort | uniq -c  # jobs that got an allocation; "CANCELLED by <uid>" loses the uid
