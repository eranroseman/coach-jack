import {
  useOauth,
  useSignInWithGoogle,
} from "@convex-dev/auth/methods/google/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../convex/_generated/api";
import type { ModelSelection, RecordId } from "../convex/records";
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

const recordPages = [
  { id: "coach", label: "Coach" },
  { id: "this-week", label: "This week" },
  { id: "settings", label: "Settings" },
] as const;

type RecordPage = (typeof recordPages)[number]["id"];

function pageFromLocation(): RecordPage {
  return (
    recordPages.find(({ id }) => window.location.hash === `#${id}`)?.id ??
    "coach"
  );
}

function RecordWorkspace({
  record,
  selection,
  consentVersion,
  onDeletionRequested,
}: {
  record: { recordId: RecordId; timeZone: string };
  selection: ModelSelection;
  consentVersion: number | null;
  onDeletionRequested: (recordId: RecordId) => void;
}) {
  const renew = useMutation(api.records.renewConsent);
  const [{ page, visited }, setNavigation] = useState(() => {
    const page = pageFromLocation();
    return { page, visited: new Set([page]) };
  });
  const [draftStarter, setDraftStarter] = useState<{ message: string }>();
  const [logRequest, setLogRequest] = useState<object>();

  const activate = useCallback((page: RecordPage) => {
    setNavigation((current) =>
      current.page === page
        ? current
        : { page, visited: new Set([...current.visited, page]) },
    );
  }, []);

  useEffect(() => {
    const syncPage = () => activate(pageFromLocation());
    window.addEventListener("popstate", syncPage);
    window.addEventListener("hashchange", syncPage);
    return () => {
      window.removeEventListener("popstate", syncPage);
      window.removeEventListener("hashchange", syncPage);
    };
  }, [activate]);

  function navigate(nextPage: RecordPage) {
    if (nextPage !== pageFromLocation()) {
      window.history.pushState(null, "", `#${nextPage}`);
    }
    activate(nextPage);
  }

  return (
    <>
      <nav className="record-nav" aria-label="Coaching record">
        {recordPages.map(({ id, label }) => (
          <a
            key={id}
            href={`#${id}`}
            aria-current={page === id ? "page" : undefined}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              ) {
                return;
              }
              event.preventDefault();
              navigate(id);
            }}
          >
            {label}
          </a>
        ))}
      </nav>
      <div hidden={page !== "coach"}>
        {consentVersion === null && (
          <Consent
            selection={selection}
            renew={() => renew({ recordId: record.recordId, selection })}
          />
        )}
        <Coach
          recordId={record.recordId}
          consentVersion={consentVersion}
          draftStarter={draftStarter}
          onLogActivity={() => {
            setLogRequest({});
            navigate("this-week");
          }}
        />
      </div>
      {visited.has("this-week") && (
        <div hidden={page !== "this-week"}>
          <ThisWeek
            {...record}
            logRequest={logRequest}
            onCoachDraft={(message) => {
              setDraftStarter({ message });
              navigate("coach");
            }}
          />
        </div>
      )}
      {visited.has("settings") && (
        <div hidden={page !== "settings"}>
          <Settings
            record={record}
            active={page === "settings"}
            onDeletionRequested={onDeletionRequested}
          />
        </div>
      )}
    </>
  );
}

function CoachingRecord() {
  const current = useQuery(api.records.current, {});
  const deletionStatus = useQuery(api.records.deletionStatus, {});
  const start = useMutation(api.records.start);
  const [deletionObserved, setDeletionObserved] = useState(false);

  useEffect(() => {
    if (deletionStatus === "deleting") setDeletionObserved(true);
  }, [deletionStatus]);

  if (!current) return <p role="status">Loading your coaching record…</p>;
  const { record, selection, consentVersion } = current;

  if (record) {
    return (
      <RecordWorkspace
        key={record.recordId}
        record={record}
        selection={selection}
        consentVersion={consentVersion}
        onDeletionRequested={() => setDeletionObserved(true)}
      />
    );
  }

  return (
    <>
      <p role="status" hidden={deletionStatus === null && !deletionObserved}>
        {deletionStatus === undefined && "Checking your coaching record…"}
        {deletionStatus === "deleting" &&
          "Coaching record deletion in progress…"}
        {deletionStatus === null &&
          deletionObserved &&
          "Your coaching record was deleted."}
      </p>
      {deletionStatus === null && (
        <Consent
          selection={selection}
          start={async (timeZone) => {
            const url = new URL(window.location.href);
            url.hash = "";
            window.history.replaceState(window.history.state, "", url);
            const recordId = await start({ timeZone, selection });
            setDeletionObserved(false);
            return recordId;
          }}
        />
      )}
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
