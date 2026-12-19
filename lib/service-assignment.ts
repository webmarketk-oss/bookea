const allPattern = /^(toutes?|tous)$/i;

export function parseAssignedNames(value?: string | null) {
  return String(value || "")
    .split(/[,/;]+/)
    .map((item) => item.trim())
    .filter((item) => item && !allPattern.test(item));
}

export function assignmentAllows(assignment: string | null | undefined, name: string) {
  const selected = parseAssignedNames(assignment);
  if (selected.length === 0) {
    return true;
  }
  const needle = name.trim().toLowerCase();
  if (!needle) {
    return false;
  }
  return selected.some((item) => {
    const current = item.toLowerCase();
    return current === needle || current.includes(needle) || needle.includes(current);
  });
}

export function firstAllowedName(assignment: string | null | undefined, names: string[]) {
  return names.find((name) => assignmentAllows(assignment, name)) || "";
}
