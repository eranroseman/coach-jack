import { ConvexError } from "convex/values";
import { useState, type FormEvent } from "react";
import type { ModelSelection } from "../convex/records";

type Props = { selection: ModelSelection } & (
  | { start: (timeZone: string) => Promise<unknown> }
  | { renew: () => Promise<unknown> }
);

const providerNames = new Map([
  ["amazon-bedrock", "Amazon Bedrock"],
  ["azure", "Azure"],
  ["google-vertex", "Google Vertex"],
]);

export function Consent(props: Props) {
  const { model, providers } = props.selection;
  const renewing = "renew" in props;
  const names = providers.map(
    (provider) => providerNames.get(provider) ?? provider,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(undefined);
    setPending(true);
    try {
      if (renewing) await props.renew();
      else
        await props.start(
          String(new FormData(event.currentTarget).get("timeZone") ?? ""),
        );
    } catch (cause) {
      setError(
        cause instanceof ConvexError && cause.data === "CONSENT_REQUIRED"
          ? "Chat settings changed. Review the updated notice before agreeing."
          : renewing
            ? "Your agreement couldn’t be saved. Please try again."
            : "The record couldn’t be started. Check your time zone and try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel consent-panel" aria-labelledby="consent-heading">
      <h2 id="consent-heading">
        {renewing
          ? "Review your chat settings"
          : "Your private coaching record"}
      </h2>
      {renewing ? (
        <p>
          To chat again, review the model and providers below. You can still
          view your record and log activities in This week. Agreeing starts a
          fresh conversation across your devices. Earlier messages stay visible
          in this tab and won’t be sent with new messages.
        </p>
      ) : (
        <p>
          Coach Jack stores your coaching record in hosted Convex storage so you
          can use it across devices. The record can include your coaching
          answers, completed activities, plans, and reminder settings.
        </p>
      )}
      <p>
        Coach Jack keeps your conversation history in this browser tab. When you
        send a message, it sends text from the current conversation and only the
        saved coaching facts needed for that reply to Kilo AI Gateway and the
        inference provider that processes the request.
      </p>
      <p>
        Coach Jack requests <strong>{model}</strong> through{" "}
        {new Intl.ListFormat("en", { type: "disjunction" }).format(names)} only.
        It asks Kilo not to route to providers that collect or retain prompts,
        and it does not allow fallback to another provider. If no allowed route
        is available, the reply will fail.
      </p>
      <p>
        Retention of submitted data depends on Kilo and the selected provider’s
        policies and settings. See the{" "}
        <a href="https://kilo.ai/privacy">Kilo privacy policy</a> and the
        current <a href="https://kilo.ai/providers">provider policies</a>.
      </p>
      <p>
        You can delete your saved coaching record in Settings. That removes the
        stored record and its related data from Coach Jack. Copies already sent
        to Kilo or an inference provider remain subject to their retention
        policies.
      </p>
      <form onSubmit={submit}>
        {!renewing && (
          <label>
            Confirm your time zone
            <input
              name="timeZone"
              required
              defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={pending}>
          {renewing
            ? "Agree and continue chatting"
            : "Start my coaching record"}
        </button>
      </form>
    </section>
  );
}
