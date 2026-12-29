import {
  useOauth,
  useSignInWithGoogle,
} from "@convex-dev/auth/methods/google/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import { ActivityForm } from "./ActivityForm";
import { Coach } from "./Coach";
import { Consent } from "./Consent";
import { Settings } from "./Settings";
import { ThisWeek } from "./ThisWeek";

function SignIn() {
  const { signIn } = useSignInWithGoogle(api.auth);
  const { flowError } = useOauth();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function continueWithGoogle() {
    setFailed(false);
    setPending(true);
    const result = await signIn();
    if (result.status === "error") {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <section className="panel access-panel" aria-label="Sign in">
      <p>Sign in with your invited Google account.</p>
      {(failed || (flowError && !pending)) && (
        <p role="alert">Google sign-in didn’t complete. Please try again.</p>
      )}
      <button
        className="button-primary"
        type="button"
        onClick={continueWithGoogle}
        disabled={pending}
      >
        Continue with Google
      </button>
    </section>
  );
}

function CoachingRecord() {
  const current = useQuery(api.records.current, {});
  const start = useMutation(api.records.start);
  const renew = useMutation(api.records.renewConsent);
  const save = useMutation(api.activities.log);
  const [page, setPage] = useState("Coach");

  if (!current) return <p role="status">Loading your coaching record…</p>;
  const { record, selection, consentVersion } = current;

  return (
    <>
      {record === null ? (
        <Consent
          selection={selection}
          start={(timeZone) => {
            setPage("Coach");
            return start({ timeZone, selection });
          }}
        />
      ) : (
        <>
          <nav className="record-nav" aria-label="Coaching record">
            {["Coach", "This week", "Settings"].map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={page === name}
                onClick={() => setPage(name)}
              >
                {name}
              </button>
            ))}
          </nav>
          <div hidden={page !== "Coach"}>
            {consentVersion === null && (
              <Consent
                selection={selection}
                renew={() => renew({ recordId: record.recordId, selection })}
              />
            )}
            <Coach recordId={record.recordId} consentVersion={consentVersion} />
          </div>
          <div
            key={record.recordId}
            className="week-layout"
            hidden={page !== "This week"}
          >
            {page === "This week" && <ThisWeek {...record} />}
            <ActivityForm {...record} save={save} />
          </div>
        </>
      )}
      {(!record || page === "Settings") && <Settings record={record} />}
    </>
  );
}

function PilotAccess() {
  const viewer = useQuery(api.pilot.viewer, {});
  const { signOut } = useAuthActions();
  const [signOutFailed, setSignOutFailed] = useState(false);

  if (!viewer) return <p role="status">Checking your invitation…</p>;
  if (viewer.status === "signedOut") return <SignIn />;

  return (
    <>
      {viewer.status === "invitationRequired" ? (
        <section
          className="panel access-panel"
          aria-labelledby="invitation-heading"
        >
          <h2 id="invitation-heading">Invitation required</h2>
          <p>
            Sign out and use the Google account that received your invitation.
          </p>
        </section>
      ) : (
        <CoachingRecord />
      )}
      <button
        className="sign-out"
        type="button"
        onClick={async () => {
          setSignOutFailed(false);
          try {
            await signOut();
          } catch {
            setSignOutFailed(true);
          }
        }}
      >
        Sign out
      </button>
      {signOutFailed && (
        <p role="alert">Sign-out didn’t complete. Please try again.</p>
      )}
    </>
  );
}

export default function App() {
  const { isLoading, isAuthenticated } = useConvexAuth();

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>Coach Jack</h1>
      </header>
      {isLoading ? (
        <p role="status">Checking your session…</p>
      ) : isAuthenticated ? (
        <PilotAccess />
      ) : (
        <SignIn />
      )}
    </main>
  );
}
