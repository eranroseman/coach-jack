import { useSignInWithUsernamePassword } from "@convex-dev/auth/methods/username-password/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";

export function AcceptanceSignIn() {
  const { signIn, pending } = useSignInWithUsernamePassword(api.acceptanceAuth);
  const [failed, setFailed] = useState(false);

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>Coach Jack</h1>
      </header>
      <section className="panel access-panel" aria-label="Acceptance sign-in">
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setFailed(false);
            const data = new FormData(event.currentTarget);
            const username = data.get("username");
            const password = data.get("password");
            if (typeof username !== "string" || typeof password !== "string")
              return;
            const result = await signIn({ username, password });
            if (result.status === "complete") {
              window.location.replace("/");
              return;
            }
            setFailed(true);
          }}
        >
          <label>
            Username
            <input
              name="username"
              type="text"
              autoComplete="username"
              required
              disabled={pending}
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={pending}
            />
          </label>
          {failed && <p role="alert">The test account could not sign in.</p>}
          <button type="submit" disabled={pending}>
            Sign in
          </button>
        </form>
      </section>
    </main>
  );
}
