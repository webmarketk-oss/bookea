function createInboxQueue() {
  const jobs = new Map();
  return {
    accept(message) {
      const id = String(message?.id || "").trim();
      if (!id) {
        return { accepted: false, reason: "missing_id" };
      }
      if (jobs.has(id)) {
        return { accepted: true, duplicate: true, id };
      }
      jobs.set(id, {
        id,
        centerId: String(message.centerId || ""),
        status: "queued",
        payload: message.payload || {},
        enqueuedAt: new Date().toISOString(),
      });
      return { accepted: true, duplicate: false, id };
    },
    get(id) {
      return jobs.get(id) || null;
    },
    async processNext(worker) {
      const job = [...jobs.values()].find((item) => item.status === "queued");
      if (!job) {
        return null;
      }
      job.status = "processing";
      try {
        job.result = await worker(job);
        job.status = "done";
      } catch (error) {
        job.status = "failed";
        job.error = error instanceof Error ? error.message : "failed";
      }
      return job;
    },
  };
}

module.exports = {
  createInboxQueue,
};
