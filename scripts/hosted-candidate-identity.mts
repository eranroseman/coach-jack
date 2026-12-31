export type Selection = { model: string; providers: string[] };

function matches(pattern: RegExp) {
  return (value: unknown): value is string =>
    typeof value === "string" && pattern.test(value);
}

export const validCommit = matches(/^[0-9a-f]{40}$/);
export const validFingerprint = matches(/^[0-9a-f]{64}$/);
export const validId = matches(/^[a-zA-Z0-9_-]{1,128}$/);
export const validDeployment = matches(/^[a-z0-9-]{1,128}$/);

export function validSelection(
  selection: Selection | undefined | null,
): selection is Selection {
  return (
    !!selection &&
    typeof selection.model === "string" &&
    /^[a-zA-Z0-9._/-]{1,256}$/.test(selection.model) &&
    Array.isArray(selection.providers) &&
    selection.providers.length > 0 &&
    selection.providers.every(
      (name) =>
        typeof name === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(name),
    ) &&
    new Set(selection.providers).size === selection.providers.length
  );
}
