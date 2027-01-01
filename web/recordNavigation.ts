export const recordPages = [
  { id: "coach", label: "Coach" },
  { id: "this-week", label: "Plan & progress" },
  { id: "settings", label: "Settings" },
] as const;

export type RecordPage = (typeof recordPages)[number]["id"];

export type RecordDestination =
  RecordPage | "this-week/goals" | "settings/privacy";

export function destinationFromLocation(
  defaultPage: RecordPage,
): RecordDestination {
  const hash = window.location.hash;
  if (hash === "#this-week/goals") return "this-week/goals";
  if (hash === "#settings/privacy") return "settings/privacy";
  return recordPages.find(({ id }) => hash === `#${id}`)?.id ?? defaultPage;
}

export function pageForDestination(destination: RecordDestination): RecordPage {
  if (destination === "this-week/goals") return "this-week";
  if (destination === "settings/privacy") return "settings";
  return destination;
}

export function pageFromLocation(defaultPage: RecordPage): RecordPage {
  return pageForDestination(destinationFromLocation(defaultPage));
}

export function isPlainClick(event: React.MouseEvent<HTMLAnchorElement>) {
  return (
    event.button === 0 &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}
