import { ConvexError } from "convex/values";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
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
  const [error, setError] = useState<
    "invalidTimeZone" | "changed" | "failed"
  >();
  const zoneInput = useRef<HTMLInputElement>(null);
  const invalidTimeZone = error === "invalidTimeZone";

  useLayoutEffect(() => {
    const input = zoneInput.current;
    if (invalidTimeZone && input?.form?.contains(document.activeElement)) {
      input.focus();
    }
  }, [invalidTimeZone]);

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
      const code = cause instanceof ConvexError ? cause.data : undefined;
      if (code === "CONSENT_REQUIRED") setError("changed");
      else if (!renewing && code === "INVALID_TIME_ZONE")
        setError("invalidTimeZone");
      else setError("failed");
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
      {!renewing && (
        <p className="consent-intro">
          Start with movement, nutrition, sleep, stress, social connection or
          substance use. You can stay with one topic, skip questions or log an
          action before talking with Jack.
        </p>
      )}
      {renewing && (
        <p className="consent-intro">
          Review the updated model and providers to resume chat. You can still
          view and log activities in the Week tab and manage private lifestyle
          ratings in Settings.
        </p>
      )}
      <div className="consent-facts">
        {!renewing && (
          <section>
            <h3>What Coach Jack saves</h3>
            <p>
              Convex hosts your record for access across devices. It can include
              coaching answers, activities, plans, optional private lifestyle
              ratings and reminder settings.
            </p>
          </section>
        )}
        <section>
          <h3>What gets sent when you chat</h3>
          <p>
            Chat history stays in this tab. When you send a message, Kilo AI
            Gateway and the inference provider receive your message, recent
            messages from this conversation, and only the saved facts needed to
            reply.
          </p>
          <p>
            Ratings stay private unless you share them individually. Renewing
            chat consent shares no additional ratings. You can withdraw
            permission in Settings. Messages already sent cannot be recalled.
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
              ref={zoneInput}
              name="timeZone"
              required
              readOnly={pending}
              defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
              aria-invalid={invalidTimeZone || undefined}
              aria-describedby={
                invalidTimeZone ? "consent-time-zone-error" : undefined
              }
              onInput={() => {
                if (invalidTimeZone) setError(undefined);
              }}
            />
          </label>
        )}
        {invalidTimeZone && (
          <p id="consent-time-zone-error" role="alert">
            Enter a time zone such as America/Chicago.
          </p>
        )}
        {error === "changed" && (
          <p role="alert">
            Chat settings changed. Review the updated notice before agreeing.
          </p>
        )}
        {error === "failed" && (
          <p role="alert">
            {renewing
              ? "Your agreement couldn’t be saved. Please try again."
              : "The record couldn’t be started. Please try again."}
          </p>
        )}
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
