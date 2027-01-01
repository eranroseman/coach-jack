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

## Run it in an iPhone simulator

Run the **Phone simulator** workflow on GitHub. It needs no Mac, Apple account or secrets:

```bash
gh workflow run phone-simulator.yml
```

It builds the app, starts a backend on the same machine and runs [the proof](simulator/proof.mjs) in two jobs, one for offline logs and signing out, and one for **Done**. The app goes offline when the script stops the backend. Expect about 30 minutes. A failed run keeps its screenshots for seven days.

## Put it on an iPhone

This needs the paid Apple Developer Program and a free Expo account, but no Mac. Expo builds the app in the cloud. The phone reaches a disposable Convex deployment, because it can't reach a backend on your computer.

1. From the repository root, create the deployment. It expires after five days, the longest Convex allows.

   ```bash
   npx convex deployment create <team>:coach-jack:dev/iphone-proof --type dev --expiration "in 5 days"
   echo "CONVEX_DEPLOYMENT=dev:<deployment name>" > .env.iphone-proof
   npx convex env set AUTH_GOOGLE_CLIENT_ID placeholder --env-file .env.iphone-proof
   npx convex env set AUTH_GOOGLE_CLIENT_SECRET placeholder --env-file .env.iphone-proof
   npx convex dev --once --env-file .env.iphone-proof
   ```

2. Sign in to Expo, connect the project and give it the deployment's address.

   ```bash
   cd mobile
   npx eas-cli@latest login
   npx eas-cli@latest init
   npx eas-cli@latest env:create --environment preview --name EXPO_PUBLIC_CONVEX_URL --value https://<deployment name>.convex.cloud --visibility plaintext
   ```

3. Register the iPhone. Open the link on it and install the profile.

   ```bash
   npx eas-cli@latest device:create
   ```

4. Build the app. Sign in to Apple when asked, and let Expo manage the signing.

   ```bash
   npx eas-cli@latest build --platform ios --profile proof
   ```

5. Open the build's link on the iPhone and install it. If iOS asks for Developer Mode, turn it on in **Settings > Privacy & Security**.

6. From the repository root, create an invite code. It is shown once.

   ```bash
   npx convex run inviteCodes:create --env-file .env.iphone-proof
   ```

To go offline, use airplane mode with Wi-Fi off. Afterwards, delete the app and the deployment.

## Check it

- `npm run typecheck --prefix mobile` checks the app.
- `npx vitest run mobile/src` tests the queue, sending and **Done** on a real SQLite file.
