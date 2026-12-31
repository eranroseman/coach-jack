import { useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import type { ActivityId } from "../convex/activities";
import type { RecordId } from "../convex/records";

export function EntryReview({
  recordId,
  activityId,
}: {
  recordId: RecordId;
  activityId: ActivityId;
}) {
  const matches = useQuery(api.activities.matches, { recordId, activityId });
  return (
    <>
      {!!matches?.length && (
        <div>
          <p>Saving changes will reassess these commitments.</p>
          <ul>
            {matches.map(({ id, type }) => (
              <li key={id}>{type}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
