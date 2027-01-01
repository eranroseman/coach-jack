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
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api } from "../convex/_generated/api";
import {
  recordPages,
  destinationFromLocation,
  pageForDestination,
  isPlainClick,
  type RecordDestination,
  type RecordPage,
} from "./recordNavigation";
import type {
  ChatPermission,
  ModelSelection,
  RecordId,
} from "../convex/records";

const KnowledgeLibrary = lazy(() =>
  import("./KnowledgeLibrary").then(({ KnowledgeLibrary }) => ({
    default: KnowledgeLibrary,
  })),
);
const Coach = lazy(() =>
  import("./Coach").then(({ Coach }) => ({ default: Coach })),
);
const RecordSetup = lazy(() =>
  import("./Consent").then(({ RecordSetup }) => ({ default: RecordSetup })),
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

type GoogleAccess = {
  pending: boolean;
  error?: string;
  continueWithGoogle: () => Promise<void>;
};

function SignIn({ pending, error, continueWithGoogle }: GoogleAccess) {
  const { flowError } = useOauth();
  return (
    <section className="panel access-panel" aria-label="Sign in">
      <p>Sign in with your invited Google account.</p>
      {pending && <p role="status">Opening Google sign-in…</p>}
      {(error || (flowError && !pending)) && (
        <p role="alert">
          {error ?? "Google sign-in didn’t complete. Please try again."}
        </p>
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

// Mount inside the destination's Suspense boundary so its heading exists.
function FocusHeading({ id }: { id: string }) {
  useLayoutEffect(() => {
    const heading = document.getElementById(id);
    if (!heading || heading.closest("[hidden]")) return;
    const focused = document.activeElement;
    if (focused !== document.body && !focused?.closest("[hidden], .record-nav"))
      return;
    heading.tabIndex = -1;
    heading.focus();
  }, [id]);
  return null;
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
  chatPermission,
  afterSetup,
  onDeletionRequested,
}: {
  record: { recordId: RecordId; timeZone: string; contextVersion: number };
  selection: ModelSelection;
  consentVersion: number | null;
  chatPermission: ChatPermission;
  afterSetup: boolean;
  onDeletionRequested: (recordId: RecordId) => void;
}) {
  const [conversationId] = useState(() => crypto.randomUUID());
  const renew = useMutation(api.records.renewConsent);
  const today = useLocalToday(record.timeZone);
  const [defaultPage] = useState<RecordPage>(
    chatPermission === "off" ? "this-week" : "coach",
  );
  const [{ destination, visited }, setNavigation] = useState(() => {
    const destination = destinationFromLocation(defaultPage);
    return { destination, visited: new Set([pageForDestination(destination)]) };
  });
  const page = pageForDestination(destination);
  const history = useQuery(
    api.lifestyleReviews.history,
    page === "coach" ? { recordId: record.recordId, asOf: today } : "skip",
  );
  const [draftStarter, setDraftStarter] = useState<{ message: string }>();
  const [logRequest, setLogRequest] = useState<{ returnToCoach: () => void }>();
  const returnFocus = useRef<HTMLButtonElement>(null);
  const [coachFocus, setCoachFocus] = useState<object>();
  const [focusPage, setFocusPage] = useState(
    afterSetup ? destination : undefined,
  );

  const activate = useCallback((destination: RecordDestination) => {
    const page = pageForDestination(destination);
    setFocusPage(undefined);
    if (page !== "coach") setCoachFocus(undefined);
    if (destination !== "this-week") setLogRequest(undefined);
    setNavigation((current) =>
      current.destination === destination
        ? current
        : { destination, visited: new Set([...current.visited, page]) },
    );
  }, []);

  useEffect(() => {
    const syncPage = () => activate(destinationFromLocation(defaultPage));
    window.addEventListener("popstate", syncPage);
    window.addEventListener("hashchange", syncPage);
    return () => {
      window.removeEventListener("popstate", syncPage);
      window.removeEventListener("hashchange", syncPage);
    };
  }, [activate, defaultPage]);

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

  function navigate(next: RecordDestination) {
    if (window.location.hash !== `#${next}`) {
      window.history.pushState(null, "", `#${next}`);
    }
    activate(next);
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
              if (!isPlainClick(event)) return;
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
          {page === "coach" && history?.due && (
            <aside>
              <p>Your four-week review is ready.</p>
              {/* biome-ignore lint/a11y/useValidAnchor: Preserve native navigation for modified clicks. */}
              <a
                href="#settings/privacy"
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  navigate("settings/privacy");
                }}
              >
                Open private lifestyle review
              </a>
            </aside>
          )}
          {consentVersion === null && (
            <Suspense fallback={<p role="status">Loading the agreement…</p>}>
              {page === "coach" && <FocusHeading id="consent-heading" />}
              <Consent
                kind={chatPermission === "off" ? "first" : "renew"}
                onReturnToWeek={() => {
                  navigate("this-week");
                  setFocusPage("this-week");
                }}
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
          {chatPermission !== "off" && (
            <Suspense fallback={<p role="status">Loading Coach…</p>}>
              <Coach
                conversationId={conversationId}
                contextVersion={record.contextVersion}
                recordId={record.recordId}
                active={page === "coach"}
                consentVersion={consentVersion}
                draftStarter={draftStarter}
                onDraftStarterUsed={(used) => {
                  setDraftStarter((pending) =>
                    pending === used ? undefined : pending,
                  );
                }}
                focusRequest={
                  page === "coach" && consentVersion !== null
                    ? coachFocus
                    : undefined
                }
                onManageGoals={() => navigate("this-week/goals")}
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
          )}
          {page === "coach" && (
            <Suspense fallback={null}>
              <KnowledgeLibrary />
            </Suspense>
          )}
        </div>
      )}
      {visited.has("this-week") && (
        <div hidden={page !== "this-week"}>
          <Suspense fallback={<p role="status">Loading Week…</p>}>
            {focusPage === "this-week" && (
              <FocusHeading id="this-week-heading" />
            )}
            <ThisWeek
              {...record}
              active={page === "this-week"}
              section={destination === "this-week/goals" ? "goals" : undefined}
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
            {focusPage === "settings" && <FocusHeading id="settings-heading" />}
            <Settings
              openFromPrivacy={destination === "settings/privacy"}
              conversationId={visited.has("coach") ? conversationId : undefined}
              consentVersion={consentVersion}
              chatPermission={chatPermission}
              onOpenCoach={() => navigate("coach")}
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
  const [starting, setStarting] = useState(false);
  const deletionNotice = useRef<HTMLParagraphElement>(null);
  const recordId = current?.record?.recordId;

  useEffect(() => {
    if (deletionStatus === "deleting") setDeletionObserved(true);
  }, [deletionStatus]);

  useEffect(() => {
    if (recordId) setStarting(false);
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
        chatPermission={current.chatPermission}
        afterSetup={starting}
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
        <Suspense fallback={<p role="status">Loading record setup…</p>}>
          <RecordSetup
            start={async (timeZone) => {
              setStarting(true);
              try {
                await start({ timeZone });
                setDeletionObserved(false);
              } catch (error) {
                setStarting(false);
                throw error;
              }
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function PilotAccess({
  switchGoogleAccount,
  signOut,
  ...access
}: GoogleAccess & {
  switchGoogleAccount: () => Promise<void>;
  signOut: () => Promise<void>;
}) {
  const viewer = useQuery(api.pilot.viewer, {});
  const [signOutFailed, setSignOutFailed] = useState(false);

  if (!viewer) return <p role="status">Checking your invitation…</p>;
  if (viewer.status === "signedOut") return <SignIn {...access} />;

  return (
    <>
      {viewer.status === "invitationRequired" ? (
        <section
          className="panel access-panel"
          aria-labelledby="invitation-heading"
        >
          <h2 id="invitation-heading">Invitation required</h2>
          {viewer.verifiedEmail && <p>Signed in as {viewer.verifiedEmail}.</p>}
          <p>
            Use the Google account that received your invitation. If you’re
            unsure which address was invited, ask the person who invited you.
          </p>
          <button
            type="button"
            disabled={access.pending}
            onClick={switchGoogleAccount}
          >
            Switch Google account
          </button>
          {access.pending && <p role="status">Switching Google accounts…</p>}
          {access.error && <p role="alert">{access.error}</p>}
        </section>
      ) : (
        <CoachingRecord />
      )}
      <button
        className="sign-out"
        disabled={access.pending}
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

  const { signOut } = useAuthActions();
  const { signIn } = useSignInWithGoogle(api.auth);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const returnUrl = useRef<string>(undefined);

  async function continueWithGoogle() {
    setPending(true);
    setError(undefined);
    try {
      const result = await signIn({
        redirectTo: returnUrl.current ?? window.location.href,
      });
      if (result.status !== "error") return;
    } catch {
      // A rejected request and a provider start error both allow retry.
    }
    setError("Google sign-in didn’t complete. Please try again.");
    setPending(false);
  }

  async function switchGoogleAccount() {
    returnUrl.current = window.location.href;
    setPending(true);
    setError(undefined);
    try {
      await signOut();
    } catch {
      setError("Sign-out didn’t complete. Please try again.");
      setPending(false);
      return;
    }
    await continueWithGoogle();
  }
  const access = { pending, error, continueWithGoogle };

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>Coach Jack</h1>
      </header>
      {isLoading ? (
        <p role="status">Checking your session…</p>
      ) : isAuthenticated ? (
        <PilotAccess
          {...access}
          switchGoogleAccount={switchGoogleAccount}
          signOut={() => {
            setError(undefined);
            returnUrl.current = undefined;
            return signOut();
          }}
        />
      ) : (
        <SignIn {...access} />
      )}
    </main>
  );
}
