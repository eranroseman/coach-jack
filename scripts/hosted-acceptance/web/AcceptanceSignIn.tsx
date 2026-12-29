import {
  useSendEmailMagicLink,
  useSignInWithEmailMagicLink,
} from "@convex-dev/auth/methods/email-magic-link/react";
import { useEffect, useState } from "react";
import { api } from "../convex/_generated/api";

export function AcceptanceSignIn() {
  const [emailCode] = useState(() => new URLSearchParams(window.location.search).get("code"));

  return (
    <main className="app-shell">
      <header className="app-header"><h1>Coach Jack</h1></header>
      <section className="panel access-panel" aria-label="Acceptance sign-in">
        {emailCode === null ? <RequestLink /> : <OpenLink emailCode={emailCode} />}
      </section>
    </main>
  );
}

function RequestLink() {
  const { sendMagicLink, pending } = useSendEmailMagicLink(api.acceptanceAuth);
  const [status, setStatus] = useState<"ready" | "sent" | "failed">("ready");

  if (status === "sent") return <p role="status">Check your test inbox</p>;

  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      setStatus("ready");
      const email = new FormData(event.currentTarget).get("email");
      if (typeof email !== "string") return;
      const result = await sendMagicLink({ email });
      setStatus(result.success ? "sent" : "failed");
    }}>
      <label>
        Email
        <input name="email" type="email" autoComplete="email" required disabled={pending} />
      </label>
      {status === "failed" && <p role="alert">The sign-in link could not be sent.</p>}
      <button type="submit" disabled={pending}>Send sign-in link</button>
    </form>
  );
}

function OpenLink({ emailCode }: { emailCode: string }) {
  const state = useSignInWithEmailMagicLink(api.acceptanceAuth, { emailCode });

  useEffect(() => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  useEffect(() => {
    if (state.status === "complete") window.location.replace("/");
  }, [state.status]);

  if (state.status === "error") {
    return <p role="alert">This link could not sign you in. <a href="/acceptance-sign-in">Ask for a new link</a>.</p>;
  }
  return <p role="status">Signing you in…</p>;
}
