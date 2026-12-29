export type CrmStatusWriteDecision = "write" | "skip" | "stale";

export function decideCrmStatusWrite({
  snapshotStatus,
  storedStatus,
  requestedStatus,
}: {
  snapshotStatus: string;
  storedStatus: string;
  requestedStatus: string;
}): CrmStatusWriteDecision {
  if (storedStatus === requestedStatus) {
    return "skip";
  }
  if (storedStatus !== snapshotStatus) {
    return "stale";
  }
  return "write";
}
