import { ConvexError } from "convex/values";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import type { ModelSelection } from "../convex/records";
import { TimeZoneOptions } from "./TimeZoneOptions";
import "./Consent.css";

export function RecordSetup({
  start,
}: {
  start: (timeZone: string) => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"invalidTimeZone" | "failed">();
  const zoneInput = useRef<HTMLInputElement>(null);
  const detectedTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
      await start(
        String(new FormData(event.currentTarget).get("timeZone") ?? ""),
      );
    } catch (cause) {
      setError(
        cause instanceof ConvexError && cause.data === "INVALID_TIME_ZONE"
          ? "invalidTimeZone"
          : "failed",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel consent-panel" aria-labelledby="setup-heading">
      <h2 id="setup-heading">Your private coaching record</h2>
      <p className="consent-intro">
        Start with physical activity, nutrition, sleep, stress, social
        connection or substance use. You can stay with one topic, skip questions
        or log an action before talking with Jack.
      </p>
      <div className="consent-facts">
        <section>
          <h3>What Coach Jack saves</h3>
          <p>
            Convex hosts your record for access across devices. It can include
            saved answers, activities, plans, optional private lifestyle ratings
            and reminder settings.
          </p>
        </section>
        <section>
          <h3>What deletion covers</h3>
          <p>Delete your record and related data in Settings.</p>
        </section>
      </div>
      <form onSubmit={submit}>
        <label>
          Confirm your time zone
          <input
            ref={zoneInput}
            name="timeZone"
            required
            readOnly={pending}
            defaultValue={detectedTimeZone}
            list="record-start-time-zones"
            aria-invalid={invalidTimeZone || undefined}
            aria-describedby={
              invalidTimeZone
                ? "consent-time-zone-error consent-time-zone-help"
                : "consent-time-zone-help"
            }
            onInput={() => {
              if (invalidTimeZone) setError(undefined);
            }}
          />
        </label>
        <TimeZoneOptions
          id="record-start-time-zones"
          selected={detectedTimeZone}
        />
        <p id="consent-time-zone-help" className="muted">
          Used for action dates, week boundaries and reminder times.
        </p>
        {invalidTimeZone && (
          <p id="consent-time-zone-error" role="alert">
            Enter a time zone such as America/Chicago.
          </p>
        )}

        {error === "failed" && (
          <p role="alert">The record couldn’t be started. Please try again.</p>
        )}
        <p id="storage-decision" className="muted">
          Starting means you agree to store your record. You can decide
          separately whether to enable chat.
        </p>
        <button
          type="submit"
          aria-describedby="storage-decision"
          aria-disabled={pending || undefined}
        >
          Start my coaching record
        </button>
        <p className="action-status" role="status">
          {pending && "Starting your coaching record…"}
        </p>
      </form>
    </section>
  );
}

const providerNames = new Map([
  ["amazon-bedrock", "Amazon Bedrock"],
  ["azure", "Azure"],
  ["google-vertex", "Google Vertex"],
]);

export function Consent({
  selection,
  kind,
  renew,
  onReturnToWeek,
}: {
  selection: ModelSelection;
  kind: "first" | "renew";
  renew: () => Promise<unknown>;
  onReturnToWeek: () => void;
}) {
  const { model, providers } = selection;
  const names = providers.map((id) => providerNames.get(id) ?? id);
  const renewing = kind === "renew";
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"changed" | "failed">();
  async function agree() {
    if (pending) return;
    setError(undefined);
    setPending(true);
    try {
      await renew();
    } catch (cause) {
      setError(
        cause instanceof ConvexError && cause.data === "CONSENT_REQUIRED"
          ? "changed"
          : "failed",
      );
    } finally {
      setPending(false);
    }
  }
  const back = (
    <button type="button" onClick={onReturnToWeek}>
      Return to Week
    </button>
  );
  if (!model.trim() || !providers.length)
    return (
      <section
        className="panel consent-panel"
        aria-labelledby="consent-heading"
      >
        <h2 id="consent-heading" tabIndex={-1}>
          Chat is unavailable
        </h2>
        <p>
          We can’t show the current model and providers. You can still log
          activities in Week.
        </p>
        {back}
      </section>
    );
  return (
    <section className="panel consent-panel" aria-labelledby="consent-heading">
      <h2 id="consent-heading" tabIndex={-1}>
        {renewing ? "Review your chat settings" : "Enable chat with Coach Jack"}
      </h2>
      {renewing && (
        <p className="consent-intro">
          Review the updated model and providers to resume chat. You can still
          log activities in Week and manage private ratings in Settings.
        </p>
      )}
      <div className="consent-facts">
        <section>
          <h3>What gets sent when you chat</h3>
          <p>
            Chat history stays in this tab. When you send a message, Kilo AI
            Gateway and the inference provider receive your message, recent
            messages from this conversation, and only the saved answers needed
            to reply.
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

        <p>
          Deleting your record in Settings doesn’t remove copies already sent to
          Kilo or the inference provider.
        </p>
      </div>
      {error === "changed" && (
        <p role="alert">
          Chat settings changed. Review the updated notice before agreeing.
        </p>
      )}
      {error === "failed" && (
        <p role="alert">Your agreement couldn’t be saved. Please try again.</p>
      )}
      <p id="consent-decision" className="muted">
        {renewing
          ? "Agreeing starts a fresh conversation across your devices. Earlier messages stay visible here and won’t be sent with new messages."
          : "Agreeing enables chat across your devices. Nothing is sent until you send a message."}
      </p>
      <button
        type="button"
        onClick={agree}
        aria-describedby="consent-decision"
        aria-disabled={pending || undefined}
      >
        {renewing ? "Agree and continue chatting" : "Agree and open chat"}
      </button>
      <p className="action-status" role="status">
        {pending && "Saving your agreement…"}
      </p>
      {back}
    </section>
  );
}
