export function TimeZoneOptions({
  id,
  selected,
}: {
  id: string;
  selected: string;
}) {
  const zones = new Set(Intl.supportedValuesOf?.("timeZone"));
  zones.add(selected);

  return (
    <datalist id={id}>
      {[...zones].map((zone) => (
        <option key={zone} value={zone} />
      ))}
    </datalist>
  );
}
