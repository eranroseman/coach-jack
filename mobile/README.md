# Phone proof app

This app tests the riskiest parts of the [iPhone design](../docs/iphone-app-design.md#the-iphone-proof): signing in, logging offline, encrypted storage and the **Done** notification. It isn't the product, and its screen is only for testing. Use fictional accounts.

## Run it on an Android phone

You need the Android SDK, JDK 17 or later, a phone with USB debugging on, and Python 3 on the lab host. The runner
uses Backchat's shared ADB reservation from `~/humourtrack`. Set `BACKCHAT_CHECKOUT` if your checkout is elsewhere.
`adb devices -l` lists the serial. Use the same serial when running both projects on the lab phone.

1. Install the packages. The app takes its backend types from the root project.

   ```bash
   npm ci
   npm ci --prefix mobile
   ```

2. Start a backend on this computer. Leave it running.

   ```bash
   CONVEX_AGENT_MODE=anonymous npx convex dev
   ```

   The web app's Google sign-in settings are required. The first time, set placeholders in a second terminal:

   ```bash
   npx convex env set AUTH_GOOGLE_CLIENT_ID placeholder
   npx convex env set AUTH_GOOGLE_CLIENT_SECRET placeholder
   ```

3. Point the app at it, and let the phone reach it over USB.

   ```bash
   echo "EXPO_PUBLIC_CONVEX_URL=http://127.0.0.1:3210" > mobile/.env.local
   export ANDROID_SERIAL='replace-with-phone-serial'
   lab_lock="${BACKCHAT_CHECKOUT:-$HOME/humourtrack}/e2e/lab_lock.py"
   python3 "$lab_lock" reserve "$ANDROID_SERIAL" CoachJack -- adb reverse tcp:3210 tcp:3210
   ```

4. Build and install the app. The release variant works without the development server, so it can start offline.

   ```bash
   cd mobile
   npm run android -- --variant release
   ```

5. From the repository root, create an invite code. It is shown once.

   ```bash
   npx convex run inviteCodes:create
   ```

The Android command reserves the chosen serial through install and launch. Pass `--binary <apk-path>` to install a
previously built APK. Start Metro separately with `npm run start` if you need it for debugging.

To go offline without changing the phone's settings, run:

```bash
python3 "$lab_lock" reserve "$ANDROID_SERIAL" CoachJack -- adb reverse --remove tcp:3210
```

Reopen the app. An open connection survives until the app closes. Run scripted device journeys through the same
`reserve` command with the automation command after `--` so the serial stays reserved for the whole journey.

## Check it

- `npm run typecheck --prefix mobile` checks the app.
- `npx vitest run mobile/src` tests the queue, sending and **Done** on a real SQLite file.
