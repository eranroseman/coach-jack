import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { Fact } from "../convex/coachingFacts";
import type { RecordId } from "../convex/records";

export function SavedFacts({ recordId }: { recordId: RecordId }) {
  const facts = useQuery(api.coachingFacts.list, { recordId });
  return (
    <section aria-label="Saved coaching facts">
      <h3>Saved coaching facts</h3>
      <p>
        Jack can use these answers in future conversations. Changing an answer
        starts fresh chat context. Messages already sent can’t be recalled.
      </p>
      {!facts ? (
        <p>Loading saved facts…</p>
      ) : facts.length === 0 ? (
        <p>No saved coaching facts.</p>
      ) : (
        facts.map((fact) => (
          <FactEditor key={fact.topic} recordId={recordId} fact={fact} />
        ))
      )}
    </section>
  );
}

function FactEditor({ recordId, fact }: { recordId: RecordId; fact: Fact }) {
  const edit = useMutation(api.coachingFacts.edit);
  const [draft, setDraft] = useState<Fact>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const label = fact.topic.replaceAll("_", " ");
  const stale = draft && draft.version !== fact.version;
  async function save(words: string | null) {
    if (pending || stale) return;
    setPending(true);
    setError(false);
    try {
      await edit({ recordId, topic: fact.topic, version: fact.version, words });
      setDraft(undefined);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <fieldset disabled={pending}>
      <legend>{label}</legend>
      {draft ? (
        <>
          <textarea
            aria-label={label}
            value={draft.words}
            onChange={(event) =>
              setDraft({ ...draft, words: event.currentTarget.value })
            }
          />
          {stale && (
            <p role="alert">
              Saved facts changed. Cancel to see the latest answer.
            </p>
          )}
          <button
            type="button"
            disabled={!!stale || !draft.words.trim()}
            onClick={() => void save(draft.words)}
          >
            Save changes
          </button>
          <button type="button" onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {fact.words}
          </p>
          <button type="button" onClick={() => setDraft(fact)}>
            Edit {label}
          </button>
          <button type="button" onClick={() => void save(null)}>
            Delete {label}
          </button>
        </>
      )}
      {error && (
        <p role="alert">
          Couldn’t confirm the change. Check the saved answer and try again.
        </p>
      )}
    </fieldset>
  );
}
