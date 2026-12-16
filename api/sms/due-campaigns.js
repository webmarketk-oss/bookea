const DUE_CAMPAIGN_MATCH = {
  sms: { jobs: [{ kind: "campaign", status: "pending" }] },
};

const DUE_CAMPAIGN_COLUMNS = "id,name,sms:settings->sms";

function isDue(sendAt, now = Date.now()) {
  const timestamp = new Date(sendAt).getTime();
  return Number.isFinite(timestamp) && timestamp <= now;
}

function dueCampaignJobs(jobs, now = Date.now()) {
  return (jobs || []).filter(
    (job) => job?.kind === "campaign" && job?.status === "pending" && isDue(job.sendAt, now),
  );
}

function selectDueCampaignCenters(supabase) {
  return supabase.from("centers").select(DUE_CAMPAIGN_COLUMNS).contains("settings", DUE_CAMPAIGN_MATCH);
}

module.exports = {
  DUE_CAMPAIGN_COLUMNS,
  DUE_CAMPAIGN_MATCH,
  dueCampaignJobs,
  selectDueCampaignCenters,
};
