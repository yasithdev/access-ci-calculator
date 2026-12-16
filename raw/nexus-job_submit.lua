function slurm_job_submit(job_desc, part_list, submit_uid)

  -- Verify that user provided an account
  if job_desc.account == nil then
    slurm.log_user("--account option required")
  return slurm.ESLURM_INVALID_ACCOUNT
  end

  -- Make sure email addresses are reasonable if provided
  local mail_user = job_desc.mail_user
  if mail_user ~= nil then
    if (not string.find(mail_user,"@") or string.find(mail_user,"your_email") or string.find(mail_user,"gburdell3") or string.find(mail_user,"[Gg][Tt]%-[Uu][Ss][Ee][Rr]")) then
      slurm.log_user("Invalid email address provided. Please review --mail-user argument in job submission.")
      return 2036
    end
  end
  return slurm.SUCCESS
end

function slurm_job_modify(job_desc, job_rec, part_list, modify_uid)
  return slurm.SUCCESS
end

return slurm.SUCCESS
