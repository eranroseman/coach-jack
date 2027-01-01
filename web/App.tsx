import { useLocalToday } from "./useLocalToday";
import {
  useOauth,
  useSignInWithGoogle,
} from "@convex-dev/auth/methods/google/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { api } from "../convex/_generated/api";
import type { ModelSelection, RecordId } from "../convex/records";

const Coach = lazy(() =>
  import("./Coach").then(({ Coach }) => ({ default: Coach })),
);
const Consent = lazy(() =>
  import("./Consent").then(({ Consent }) => ({ default: Consent })),
);
const Settings = lazy(() =>
  import("./Settings").then(({ Settings }) => ({ default: Settings })),
);
const ThisWeek = lazy(() =>
  import("./ThisWeek").then(({ ThisWeek }) => ({ default: ThisWeek })),
);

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
  { id: "this-week", label: "Week" },
  { id: "settings", label: "Settings" },
] as const;

type RecordPage = (typeof recordPages)[number]["id"];

function pageFromLocation(): RecordPage {
  return (
    recordPages.find(({ id }) => window.location.hash === `#${id}`)?.id ??
    "coach"
  );
}

function RefreshRoutines({ recordId }: { recordId: RecordId }) {
  const ensureCurrent = useMutation(api.routines.ensureCurrent);
  const retry = useRef<() => void>(undefined);
  const [refreshFailed, setRefreshFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let pending = false;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        await ensureCurrent({ recordId });
        if (active) setRefreshFailed(false);
      } catch {
        if (active) setRefreshFailed(true);
      } finally {
        pending = false;
      }
    }
    retry.current = refresh;
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      retry.current = undefined;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ensureCurrent, recordId]);
  return refreshFailed ? (
    <p role="alert">
      Couldn’t refresh routines.{" "}
      <button type="button" onClick={() => retry.current?.()}>
        Retry
      </button>
    </p>
  ) : null;
}

function RecordWorkspace({
  record,
  selection,
  consentVersion,
  initialCoachFocus,
  onDeletionRequested,
}: {
  record: { recordId: RecordId; timeZone: string; contextVersion: number };
  selection: ModelSelection;
  consentVersion: number | null;
  initialCoachFocus?: object;
  onDeletionRequested: (recordId: RecordId) => void;
}) {
  const [conversationId] = useState(() => crypto.randomUUID());
  const renew = useMutation(api.records.renewConsent);
  const today = useLocalToday(record.timeZone);
  const [{ page, visited }, setNavigation] = useState(() => {
    const page = pageFromLocation();
    return { page, visited: new Set([page]) };
  });
  const [draftStarter, setDraftStarter] = useState<{ message: string }>();
  const [logRequest, setLogRequest] = useState<{ returnToCoach: () => void }>();
  const returnFocus = useRef<HTMLButtonElement>(null);
  const [coachFocus, setCoachFocus] = useState(initialCoachFocus);

  const activate = useCallback((page: RecordPage) => {
    if (page !== "coach") setCoachFocus(undefined);
    if (page !== "this-week") setLogRequest(undefined);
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

  useEffect(() => {
    const button = returnFocus.current;
    if (page !== "coach" || !button) return;
    returnFocus.current = null;
    // Browsers may still report focus on the hidden Week control during traversal.
    const frame = window.requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (
        focused === document.body ||
        focused?.closest("[hidden]") ||
        focused === button.closest("#coach")
      ) {
        button.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [page]);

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
      <RefreshRoutines key={today} recordId={record.recordId} />
      {visited.has("coach") && (
        <div hidden={page !== "coach"}>
          {consentVersion === null && (
            <Suspense fallback={<p role="status">Loading the agreement…</p>}>
              <Consent
                selection={selection}
                renew={async () => {
                  setCoachFocus({});
                  try {
                    await renew({ recordId: record.recordId, selection });
                  } catch (error) {
                    setCoachFocus(undefined);
                    throw error;
                  }
                }}
              />
            </Suspense>
          )}
          <Suspense fallback={<p role="status">Loading Coach…</p>}>
            <Coach
              conversationId={conversationId}
              contextVersion={record.contextVersion}
              timeZone={record.timeZone}
              recordId={record.recordId}
              active={page === "coach"}
              consentVersion={consentVersion}
              draftStarter={draftStarter}
              focusRequest={
                page === "coach" && consentVersion !== null
                  ? coachFocus
                  : undefined
              }
              onViewWeek={() => navigate("this-week")}
              onLogActivity={(button) => {
                setLogRequest({
                  returnToCoach: () => {
                    returnFocus.current = button;
                    window.history.back();
                  },
                });
                navigate("this-week");
              }}
            />
          </Suspense>
        </div>
      )}
      {visited.has("this-week") && (
        <div hidden={page !== "this-week"}>
          <Suspense fallback={<p role="status">Loading Week…</p>}>
            <ThisWeek
              {...record}
              active={page === "this-week"}
              logRequest={logRequest}
              onCoachDraft={(message) => {
                setDraftStarter({ message });
                navigate("coach");
              }}
            />
          </Suspense>
        </div>
      )}
      {visited.has("settings") && (
        <div hidden={page !== "settings"}>
          <Suspense fallback={<p role="status">Loading Settings…</p>}>
            <Settings
              conversationId={conversationId}
              consentVersion={consentVersion}
              record={record}
              active={page === "settings"}
              onDeletionRequested={onDeletionRequested}
            />
          </Suspense>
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
  const [focusDeletion, setFocusDeletion] = useState(false);
  const [startFocus, setStartFocus] = useState<object>();
  const deletionNotice = useRef<HTMLParagraphElement>(null);
  const recordId = current?.record?.recordId;

  useEffect(() => {
    if (deletionStatus === "deleting") setDeletionObserved(true);
  }, [deletionStatus]);

  useEffect(() => {
    if (recordId) setStartFocus(undefined);
  }, [recordId]);

  useEffect(() => {
    if (!focusDeletion || recordId || !deletionNotice.current) return;
    if (document.activeElement === document.body)
      deletionNotice.current.focus();
    if (deletionStatus === null) setFocusDeletion(false);
  }, [deletionStatus, focusDeletion, recordId]);

  if (!current) return <p role="status">Loading your coaching record…</p>;
  const { record, selection, consentVersion } = current;

  if (record) {
    return (
      <RecordWorkspace
        key={record.recordId}
        record={record}
        selection={selection}
        consentVersion={consentVersion}
        initialCoachFocus={startFocus}
        onDeletionRequested={() => {
          setDeletionObserved(true);
          setFocusDeletion(true);
        }}
      />
    );
  }

  return (
    <>
      <p
        ref={deletionNotice}
        role="status"
        tabIndex={-1}
        hidden={deletionStatus === null && !deletionObserved}
      >
        {deletionStatus === undefined && "Checking your coaching record…"}
        {deletionStatus === "deleting" &&
          "Coaching record deletion in progress…"}
        {deletionStatus === null &&
          deletionObserved &&
          "Your coaching record was deleted."}
      </p>
      {deletionStatus === null && (
        <Suspense fallback={<p role="status">Loading the agreement…</p>}>
          <Consent
            selection={selection}
            start={async (timeZone) => {
              setStartFocus({});
              const url = new URL(window.location.href);
              url.hash = "";
              window.history.replaceState(window.history.state, "", url);
              try {
                await start({ timeZone, selection });
                setDeletionObserved(false);
              } catch (error) {
                setStartFocus(undefined);
                throw error;
              }
            }}
          />
        </Suspense>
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
