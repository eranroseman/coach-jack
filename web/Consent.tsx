import { ConvexError } from "convex/values";
import { useState, type FormEvent } from "react";
import type { ModelSelection } from "../convex/records";
import "./Consent.css";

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
      {renewing && (
        <p className="consent-intro">
          Review the updated model and providers to resume chat. You can still
          view and log activities in the Week tab.
        </p>
      )}
      <div className="consent-facts">
        {!renewing && (
          <section>
            <h3>What Coach Jack saves</h3>
            <p>
              Convex hosts your record for access across devices. It can include
              coaching answers, activities, plans and reminder settings.
            </p>
          </section>
        )}
        <section>
          <h3>What gets sent when you chat</h3>
          <p>
            Chat history stays in this tab. When you send a message, Kilo AI
            Gateway and the inference provider receive the current conversation
            and only the saved facts needed to reply.
          </p>
          <p>
            Coach Jack requests <strong>{model}</strong> through{" "}
            {new Intl.ListFormat("en", { type: "disjunction" }).format(names)}{" "}
            only.
          </p>
          <details className="consent-provider-details">
            <summary>Provider routing and retention</summary>
            <p>
              Coach Jack asks Kilo to avoid providers that collect or retain
              prompts and disables fallback routing. The reply fails if no
              allowed route is available.
            </p>
            <p>
              Retention of submitted data depends on the provider settings, the{" "}
              <a href="https://kilo.ai/privacy">Kilo privacy policy</a> and the{" "}
              <a href="https://kilo.ai/providers">provider policies</a>.
            </p>
          </details>
        </section>
        <section>
          <h3>What deletion covers</h3>
          <p>
            Delete your record and related data in Settings. Kilo and the
            inference provider’s retention policies still apply to copies they
            received.
          </p>
        </section>
      </div>
      <form onSubmit={submit}>
        {!renewing && (
          <label>
            Confirm your time zone
            <input
              name="timeZone"
              required
              readOnly={pending}
              defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <p id="consent-decision" className="muted">
          {renewing
            ? "Agreeing starts a fresh conversation across your devices. Earlier messages stay visible here and won’t be sent with new messages."
            : "Starting means you agree to the storage and model processing above."}
        </p>
        <button
          type="submit"
          aria-describedby="consent-decision"
          aria-disabled={pending || undefined}
        >
          {renewing
            ? "Agree and continue chatting"
            : "Start my coaching record"}
        </button>
        <p className="action-status" role="status">
          {pending &&
            (renewing
              ? "Saving your agreement…"
              : "Starting your coaching record…")}
        </p>
      </form>
    </section>
  );
}
