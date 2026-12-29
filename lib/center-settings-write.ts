export function centerSettingsWritePlan(
  previous: unknown,
  merged: unknown,
  emitRequested: boolean,
) {
  const unchanged =
    previous != null && JSON.stringify(previous) === JSON.stringify(merged);

  return {
    write: !unchanged,
    emit: emitRequested && !unchanged,
  };
}
