import { ConvexAuthProvider, useAuthActions } from "@convex-dev/auth/react";
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";
import {
  useConvexAuth,
  useConvexConnectionState,
  useMutation,
  useQuery,
} from "convex/react";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api, PhoneClient } from "./src/backend";
import { openStore } from "./src/database";
import { isoWeek, localDate } from "./src/dates";
import { DONE, parseFollowUp, saveDone } from "./src/followUp";
import {
  logFor,
  type LogBody,
  type PhoneRecord,
  type PlannedAction,
  type QueuedLog,
  type Store,
} from "./src/store";
import { createSync } from "./src/sync";

const url = process.env.EXPO_PUBLIC_CONVEX_URL;
if (!url) throw new Error("Set EXPO_PUBLIC_CONVEX_URL before building.");

const opened = (() => {
  try {
    return openStore();
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
})();

const category = "follow-up";
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export default function App() {
  if ("failed" in opened)
    return (
      <View style={[styles.screen, styles.content]}>
        <Text style={styles.title}>
          Coach Jack can't open its phone storage
        </Text>
        <Text style={styles.text}>
          {opened.failed} Nothing was deleted. Close the app and open it again.
        </Text>
      </View>
    );
  return <Session store={opened.store} cipher={opened.cipher} />;
}

/** Signing out replaces the whole session, so nothing in flight can reach the next one. */
function Session({ store, cipher }: { store: Store; cipher: string }) {
  const start = () => ({
    id: Crypto.randomUUID(),
    client: new PhoneClient(url!, { unsavedChangesWarning: false }),
    storage: store.session(),
  });
  const [session, setSession] = useState(start);

  function onErased() {
    setSession(start());
    // Close it after its screen is gone, which still needs to unsubscribe.
    setTimeout(() => void session.client.close(), 0);
  }

  return (
    <ConvexAuthProvider
      key={session.id}
      client={session.client}
      api={api.auth}
      storage={session.storage}
      ambientSignIns={[]}
    >
      <Proof store={store} cipher={cipher} onErased={onErased} />
      <StatusBar style="dark" />
    </ConvexAuthProvider>
  );
}

function Proof({
  store,
  cipher,
  onErased,
}: {
  store: Store;
  cipher: string;
  onErased: () => void;
}) {
  useSyncExternalStore(store.subscribe, store.version);
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { isWebSocketConnected } = useConvexConnectionState();
  const [notice, setNotice] = useState("");
  const record = store.record();
  useFollowUps(store, setNotice);
  const empty = !record;
  useEffect(() => {
    // Follow-ups belong to a record, so none should outlive it.
    if (empty) void clearAllFollowUps();
  }, [empty]);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      // Otherwise the iPhone keyboard covers the buttons below a field.
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
    >
      <Text style={styles.title}>Coach Jack phone proof</Text>
      <Text style={styles.muted} testID="status">
        {isWebSocketConnected ? "Online" : "Offline"} ·{" "}
        {isLoading
          ? "Checking sign-in"
          : isAuthenticated
            ? "Signed in"
            : "Signed out"}{" "}
        · Encrypted with SQLCipher {cipher}
      </Text>
      {!!notice && (
        <Text
          style={styles.notice}
          testID="notice"
          accessibilityLiveRegion="polite"
        >
          {notice}
        </Text>
      )}
      {/* Show saved work before sign-in finishes. Offline, it never does. */}
      {record && <Week store={store} record={record} setNotice={setNotice} />}
      {isAuthenticated ? <Account store={store} /> : !isLoading && <SignIn />}
      {/* Offline, sign-in stays unconfirmed, but people can still sign out. */}
      {(isAuthenticated || (isLoading && record)) && (
        <SignOut store={store} onErased={onErased} />
      )}
    </ScrollView>
  );
}

/** Handles a tap while the app runs, and the tap that launched it. */
function useFollowUps(store: Store, setNotice: (text: string) => void) {
  useEffect(() => {
    void Notifications.setNotificationCategoryAsync(category, [
      {
        identifier: DONE,
        buttonTitle: "Done",
        // iOS can lose a background tap when the app isn't running.
        options: { opensAppToForeground: true },
      },
    ]);
    function handle(response: Notifications.NotificationResponse | null) {
      const followUp = parseFollowUp(
        response?.notification.request.content.data,
      );
      if (!response || !followUp) return;
      if (response.actionIdentifier === DONE) {
        const result = saveDone(store, followUp, new Date());
        setNotice(
          result === "queued"
            ? "Done. Your action is logged on this phone."
            : result === "already-logged"
              ? "You already logged this action."
              : "Open the action in Week to log it.",
        );
      }
      Notifications.clearLastNotificationResponse();
      void Notifications.dismissNotificationAsync(
        response.notification.request.identifier,
      );
    }
    handle(Notifications.getLastNotificationResponse());
    const subscription =
      Notifications.addNotificationResponseReceivedListener(handle);
    return () => subscription.remove();
  }, [store, setNotice]);
}

function Week({
  store,
  record,
  setNotice,
}: {
  store: Store;
  record: PhoneRecord;
  setNotice: (text: string) => void;
}) {
  const week = store.week();
  const logs = store.logs(record.recordId);
  const today = localDate(new Date(), record.timeZone);

  function add(action: PlannedAction) {
    if (!week) return;
    const now = new Date();
    const date = action.date ?? localDate(now, record.timeZone);
    const body: LogBody = logFor(action, week.week, date);
    store.add({
      id: Crypto.randomUUID(),
      recordId: record.recordId,
      writtenAt: now.toISOString(),
      body,
    });
    setNotice("Saved on this phone.");
    void clearFollowUps(action.id);
  }

  return (
    <View style={styles.section}>
      <Text style={styles.heading}>This week</Text>
      <Text style={styles.text} testID="saved-count">
        {week
          ? `${week.completedCount} saved · ${logs.filter((log) => log.state === "waiting").length} waiting`
          : "Your week will appear after the first sync."}
      </Text>
      {week?.planned.map((action) => (
        <View key={action.id} style={styles.row}>
          <Text style={styles.text}>
            {action.type} · {action.schedule} · {action.fulfilledCount} of{" "}
            {action.times}
          </Text>
          <Button
            label={`Log ${action.type}`}
            disabled={!!action.date && action.date > today}
            onPress={() => add(action)}
          />
          {action.date === today && (
            <Button
              label="Test follow-up in 15 seconds"
              onPress={async () => {
                const shown = await scheduleFollowUp(record, action, today);
                setNotice(
                  shown
                    ? "A follow-up will arrive in 15 seconds."
                    : "Notifications are off for Coach Jack.",
                );
              }}
            />
          )}
        </View>
      ))}
      {logs.map((log) => (
        <Queued key={log.id} log={log} store={store} />
      ))}
    </View>
  );
}

function Queued({ log, store }: { log: QueuedLog; store: Store }) {
  const { type, date } = log.body.activity;
  return (
    <View style={styles.row} testID={`log-${log.state}`}>
      <Text style={styles.text}>
        {type} on {date} ·{" "}
        {log.state === "waiting"
          ? "Waiting to send"
          : log.state === "unmatched"
            ? "Saved, but your plan changed, so it doesn't count toward it"
            : `Couldn't be saved (${log.problem})`}
      </Text>
      {log.state === "problem" && (
        <Button label="Try again" onPress={() => store.retry(log.id)} />
      )}
      {log.state !== "waiting" && (
        <Button
          label={log.state === "problem" ? "Delete this log" : "OK"}
          onPress={() => store.dismiss(log.id)}
        />
      )}
    </View>
  );
}

async function clearFollowUps(plannedId: string) {
  const shown = await Notifications.getPresentedNotificationsAsync();
  const due = await Notifications.getAllScheduledNotificationsAsync();
  const isFor = (data: unknown) => parseFollowUp(data)?.plannedId === plannedId;
  for (const { request } of shown)
    if (isFor(request.content.data))
      await Notifications.dismissNotificationAsync(request.identifier);
  for (const request of due)
    if (isFor(request.content.data))
      await Notifications.cancelScheduledNotificationAsync(request.identifier);
}

async function clearAllFollowUps() {
  await Notifications.cancelAllScheduledNotificationsAsync();
  await Notifications.dismissAllNotificationsAsync();
}

async function scheduleFollowUp(
  record: PhoneRecord,
  action: PlannedAction,
  date: string,
) {
  if (Platform.OS === "android")
    await Notifications.setNotificationChannelAsync(category, {
      name: "Follow-ups",
      importance: Notifications.AndroidImportance.HIGH,
    });
  const { granted } = await Notifications.requestPermissionsAsync();
  if (!granted) return false;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: "Coach Jack",
      body: "How did today's plan go?",
      categoryIdentifier: category,
      data: { recordId: record.recordId, plannedId: action.id, date },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: 15,
      channelId: category,
    },
  });
  return true;
}

function SignIn() {
  const signUp = useSignUpWithUsernamePassword(api.auth);
  const signIn = useSignInWithUsernamePassword(api.auth);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const pending = signUp.pending || signIn.pending;

  async function submit(run: typeof signIn.signIn | typeof signUp.signUp) {
    setProblem("");
    try {
      const result = await run({ username: username.trim(), password });
      if (result.status === "error") setProblem(result.userError.error);
    } catch {
      setProblem("Couldn't reach Coach Jack. Try again when you're online.");
    }
  }

  return (
    <View style={styles.section}>
      <Text style={styles.heading}>Sign in</Text>
      <Field label="Username" value={username} onChangeText={setUsername} />
      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
      />
      {!!problem && <Text style={styles.problem}>{problem}</Text>}
      <Button
        label="Sign in"
        disabled={pending}
        onPress={() => submit(signIn.signIn)}
      />
      <Button
        label="Create account"
        disabled={pending}
        onPress={() => submit(signUp.signUp)}
      />
    </View>
  );
}

function Account({ store }: { store: Store }) {
  const viewer = useQuery(api.pilot.viewer);
  const joining = viewer?.status === "invitationRequired";
  useEffect(() => {
    if (joining) store.closeRecord();
  }, [store, joining]);
  return (
    <View style={styles.section}>
      {joining && <Redeem />}
      {viewer?.status === "admitted" && <Synced store={store} />}
    </View>
  );
}

function Redeem() {
  const redeem = useMutation(api.inviteCodes.redeem);
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState("");
  return (
    <>
      <Text style={styles.heading}>Enter your invite code</Text>
      <Field label="Invite code" value={code} onChangeText={setCode} />
      {!!problem && <Text style={styles.problem}>{problem}</Text>}
      <Button
        label="Join"
        onPress={async () => {
          const result = await redeem({ code });
          setProblem(
            result === "invalid" ? "This code is wrong or already used." : "",
          );
        }}
      />
    </>
  );
}

function Synced({ store }: { store: Store }) {
  const current = useQuery(api.records.current);
  const start = useMutation(api.records.start);
  const missing = current?.record === null;
  useEffect(() => {
    if (missing) store.closeRecord();
  }, [store, missing]);
  if (!current) return null;
  const { record } = current;
  if (!record)
    return (
      <Button
        label="Start a fictional record"
        onPress={() =>
          start({
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })
        }
      />
    );
  return (
    <Sync
      key={record.recordId}
      store={store}
      recordId={record.recordId}
      timeZone={record.timeZone}
    />
  );
}

function Sync({
  store,
  recordId,
  timeZone,
}: {
  store: Store;
  recordId: NonNullable<
    NonNullable<typeof api.records.current._returnType>["record"]
  >["recordId"];
  timeZone: string;
}) {
  const logFromPhone = useMutation(api.phone.log);
  const apply = useMutation(api.planChanges.apply);
  const today = localDate(new Date(), timeZone);
  const week = isoWeek(today);
  const latest = useQuery(api.weekly.get, { week, asOf: today });

  useEffect(
    () => store.openRecord({ recordId, timeZone }),
    [store, recordId, timeZone],
  );
  useEffect(() => {
    if (latest)
      store.saveWeek(recordId, {
        week,
        completedCount: latest.completedCount,
        planned: latest.planned.map(
          ({
            id,
            type,
            pillar,
            date,
            times,
            schedule,
            criteria,
            fulfilledCount,
          }) => ({
            id,
            type,
            pillar,
            date,
            times,
            schedule,
            criteria,
            fulfilledCount,
          }),
        ),
      });
  }, [store, recordId, week, latest]);

  const sync = useMemo(
    () =>
      createSync(store, ({ id, body }) =>
        logFromPhone({
          recordId,
          submissionId: id,
          ...body,
        } as Parameters<typeof logFromPhone>[0]),
      ),
    [store, recordId, logFromPhone],
  );
  const version = useSyncExternalStore(store.subscribe, store.version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version means the queue changed
  useEffect(() => void sync(recordId), [sync, recordId, version]);
  useEffect(() => {
    // A server error leaves a log waiting without changing the queue.
    const timer = setInterval(() => void sync(recordId), 30_000);
    return () => clearInterval(timer);
  }, [sync, recordId]);

  if (!latest) return null;
  const [walk] = latest.planned;
  return (
    <>
      {!latest.hasPlan && (
        <Button
          label="Add a fictional plan"
          onPress={() =>
            apply({
              recordId,
              revision: latest.revision,
              change: {
                kind: "createWeek",
                week,
                activities: [
                  {
                    type: "Walk",
                    pillar: "movement",
                    date: today,
                    times: 1,
                    schedule: "After lunch",
                    criteria: { kind: "minutes", minutes: 20 },
                  },
                  {
                    type: "Stretch",
                    pillar: "movement",
                    date: null,
                    times: 3,
                    schedule: "Any day",
                    criteria: { kind: "done" },
                  },
                ],
              },
            })
          }
        />
      )}
      {walk && (
        <Text style={styles.muted}>Synced with the coaching record.</Text>
      )}
    </>
  );
}

function SignOut({ store, onErased }: { store: Store; onErased: () => void }) {
  const { signOut } = useAuthActions();
  function leave() {
    // Ask the server to end the session, but don't wait. It reads the token now.
    void signOut();
    store.erase();
    onErased();
  }
  return (
    <Button
      label="Sign out"
      onPress={() => {
        const unsent = store.unsent();
        if (!unsent) return leave();
        Alert.alert(
          unsent === 1
            ? "1 log on this phone hasn't been saved"
            : `${unsent} logs on this phone haven't been saved`,
          "Signing out deletes what's on this phone, including unsaved logs.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Delete and sign out",
              style: "destructive",
              onPress: leave,
            },
          ],
        );
      }}
    />
  );
}

function Field({
  label,
  ...props
}: { label: string } & React.ComponentProps<typeof TextInput>) {
  return (
    <View>
      <Text style={styles.muted}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        testID={label}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
        {...props}
      />
    </View>
  );
}

function Button({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      testID={label}
      disabled={disabled}
      onPress={() => void onPress()}
      style={({ pressed }) => [
        styles.button,
        (pressed || disabled) && styles.faded,
      ]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f6f1" },
  content: { padding: 20, paddingTop: 64, gap: 12 },
  section: { gap: 10 },
  row: { gap: 8, paddingVertical: 8 },
  title: { fontSize: 26, fontWeight: "700", color: "#1d2b24" },
  heading: { fontSize: 20, fontWeight: "600", color: "#1d2b24" },
  text: { fontSize: 17, color: "#1d2b24" },
  muted: { fontSize: 14, color: "#55635b" },
  notice: { fontSize: 17, color: "#1d5b3f" },
  problem: { fontSize: 15, color: "#9c2b1b" },
  input: {
    borderWidth: 1,
    borderColor: "#9aa69f",
    borderRadius: 8,
    padding: 12,
    fontSize: 17,
    color: "#1d2b24",
    backgroundColor: "#ffffff",
  },
  button: {
    backgroundColor: "#1d5b3f",
    borderRadius: 8,
    padding: 14,
    alignItems: "center",
  },
  buttonText: { color: "#ffffff", fontSize: 17, fontWeight: "600" },
  faded: { opacity: 0.5 },
});
