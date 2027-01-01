export const recordPages = [
  { id: "coach", label: "Coach" },
  { id: "this-week", label: "Week" },
  { id: "settings", label: "Settings" },
] as const;

export type RecordPage = (typeof recordPages)[number]["id"];

export function pageFromLocation(defaultPage: RecordPage): RecordPage {
  return (
    recordPages.find(({ id }) => window.location.hash === `#${id}`)?.id ??
    defaultPage
  );
}
