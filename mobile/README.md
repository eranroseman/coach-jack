# Phone proof app

This app tests the riskiest parts of the [iPhone design](../docs/iphone-app-design.md#the-iphone-proof): signing in, logging offline, encrypted storage and the **Done** notification. It isn't the product, and its screen is only for testing. Use fictional accounts.

## Run it on an Android phone

You need the Android SDK, JDK 17 or later, and a phone with USB debugging on.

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
   adb reverse tcp:3210 tcp:3210
   ```

4. Build and install the app. The release variant works without the development server, so it can start offline.

   ```bash
   cd mobile
   npx expo run:android --variant release
   ```

5. From the repository root, create an invite code. It is shown once.

   ```bash
   npx convex run inviteCodes:create
   ```

To go offline without changing the phone's settings, run `adb reverse --remove tcp:3210` and reopen the app. An open connection survives until the app closes.

## Check it

- `npm run typecheck --prefix mobile` checks the app.
- `npx vitest run mobile/src` tests the queue, sending and **Done** on a real SQLite file.
