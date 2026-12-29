# Coach Jack pilot runbook

Use a dedicated cloud development deployment and fictional test data. Keep production deployment pending until the hosted acceptance checks pass.

## Verify locally

From the repository root, run:

```sh
npm ci
npm run verify
npm run e2e:pilot -- --list
```

The first verification covers the deterministic Convex and web tests, generated guidance, TypeScript, and the frontend build. Playwright listing discovers the hosted cases without a browser or hosted settings.

For a local UI and callback routing check, use a fresh checkout and start `npx convex dev` in anonymous local mode. Select the local, account-free option if prompted. Set the local deployment's required `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` to fictional placeholders via `npx convex env set` and let the watcher push again. Run `npm run dev` in another terminal and open Vite's URL. The sign-in page should offer **Continue with Google**. A request to the local HTTP Actions URL (typically `http://127.0.0.1:3211`) at `/oauth/google/callback` with no parameters should return the callback error instead of the static page. Placeholders suffice for route checks.

## Configure hosted development

1. Use `npx convex login` for interactive hosted CLI access. Anonymous local Convex needs no token. For a noninteractive hosted deploy, supply a scoped `CONVEX_DEPLOY_KEY` for the intended deployment from the automation platform's secret storage. App users sign in with Google.
2. Use `npx convex dev --configure` to select the authorized cloud development project. Record the HTTP Actions origin shown in its dashboard, for example `https://<dev-deployment>.convex.site`. Keep the CLI pointed at this development deployment for the following steps.
3. In a Google OAuth **Web application** client, register `https://<dev-deployment>.convex.site/oauth/google/callback` as an authorized redirect URI. If the Google app is in Testing mode, list the fictional Google accounts for Alice, Bob and an uninvited test user as Google test users so each can reach Coach Jack. On Convex set `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` and `SITE_URL`. Set `SITE_URL` to the exact hosted frontend origin without a trailing slash. Enter secrets in the deployment dashboard or at the interactive `npx convex env set NAME` prompt.
4. Before sending coaching text to a hosted model, confirm the gateway, model and inference provider actually used on this deployment, including any possible alternate route. Coach Jack defaults to `openai/gpt-6-luna` through Kilo AI Gateway and sends request preferences allowing only Amazon Bedrock, Azure, or Google Vertex, with `data_collection: "deny"` and fallbacks disabled. Check any `COACH_MODEL` override and verify the actual route using gateway/provider configuration and request metadata. Record the route, retention periods, applicable account settings, possible training use and policy links for Kilo and every allowed inference provider. Confirm the in-app consent and linked privacy information accurately describe the verified handling of chat and relevant record facts. If route or retention remains unknown, pause hosted model testing and pilot admission until the disclosure can be verified. [Kilo privacy policy](https://kilo.ai/privacy) · [Kilo provider policies](https://kilo.ai/providers) · [Kilo API provider preferences](https://kilo.ai/docs/gateway/api-reference)
5. Set `KILO_API_KEY` on the Convex deployment for the approved route. For the reminder smoke, use a Resend key scoped to sending and a verified sender domain. Set `RESEND_API_KEY` and `REMINDER_FROM` (for example `Coach Jack <coach@example.test>`, replacing the address with your verified test sender). Use a test inbox that can receive mail for the invited account's verified Google email.
6. Run `npx convex dev --once` to push the backend after the variables are available. Run `npx @convex-dev/static-hosting upload --build` to publish frontend assets to the selected development deployment. Verify that the hosted root loads the app and that OAuth callbacks still reach the Google handler.
7. Enable invitations for the verified emails of Alice and Bob using the internal CLI function. Leave the third account uninvited. For revocation, rerun with `"enabled":false`. Test revocation with established sessions and an opted-in reminder still due. The sessions should lose coaching access and no future reminder should send while revoked.

   ```sh
   npx convex run pilot:setInvite '{"email":"alice@example.test","enabled":true}'
   npx convex run pilot:setInvite '{"email":"bob@example.test","enabled":true}'
   ```

## Capture sign-in evidence and run the browser smoke

Record two manual outcomes before the automated smoke. Sign in to the hosted dev app with an invited Google test user, confirm the consent page and start a record in `America/Chicago`. In a separate fresh browser context, sign in with the uninvited test user. Confirm **Invitation required**, with no record controls or model call. Record outcomes and the tested revision without attaching credentials or session data.

Install the Playwright browser and capture each state file through a fresh Playwright Codegen invocation with no preloaded storage. In each open window, sign in manually, return to Coach Jack, wait for the consent screen or **Talk to Coach Jack**, then close the window to save the state. Use Alice's Google account for three independent sign-ins. The shared-week test uses `alice-1.json` and `alice-2.json`. The isolation test uses `alice-isolation.json` and a separate sign-in with Bob's Google account. Capture fresh states for the cases you plan to run each time. Convex Auth rotates refresh tokens during use, so an earlier run may have invalidated the token saved in a file. Keep the files private and remove them after testing. [Playwright authentication](https://playwright.dev/docs/auth)

```sh
export PILOT_BASE_URL='https://<dev-deployment>.convex.site'
npx playwright install chromium
mkdir -p playwright/.auth
npx playwright codegen --save-storage=playwright/.auth/alice-1.json "$PILOT_BASE_URL"
npx playwright codegen --save-storage=playwright/.auth/alice-2.json "$PILOT_BASE_URL"
npx playwright codegen --save-storage=playwright/.auth/alice-isolation.json "$PILOT_BASE_URL"
npx playwright codegen --save-storage=playwright/.auth/bob.json "$PILOT_BASE_URL"
npm run e2e:pilot
```

Use fresh fictional coaching records in `America/Chicago` when beginning a run. If repeating after a successful plan confirmation, reset the disposable record through its Settings deletion flow and wait for deletion to finish before starting again. The smoke writes fictional activities on both accounts and checks account isolation. Alice's two sessions see the same chat and form receipt-backed entries. Two independent pending plan proposals compete over the same week. The confirmed plan appears in the other session and the older card reports stale when accepted. A missing URL, missing state, uninvited session or expired session requires setup before the corresponding smoke check can pass.

## Check coaching and delivery on hosted development

- Check renewed consent with two sessions on the same disposable record. On the dedicated development deployment, switch to a second evaluated model whose routing and retention you have verified. Confirm both sessions show the new model and allowed providers. Verify direct logging still works and an unanswered proposal stays available. Agree in one session and confirm both can chat again without an automatic send. In the original tab, sending a fresh message should close the old proposal. Restore the original configuration and review the notice again. The local mock gateway tests check exactly which messages leave the tab without capturing live prompts.
- Send a fictional completed-activity request. Verify the Kilo route returns a tool call (use its metadata where available), the tool creates a visible **Activity saved.** receipt, and the coach replies after the tool result. Compare type, date and minutes with **This week** or the persisted facts for that record. Use redacted evidence with the deployment revision and route.
- Run the [45-minute week](evals.md#the-45-minute-week) and [short coaching cases](evals.md#short-cases) with fictional records. Compare visible answers with receipts, plan links and persisted facts. Have a human reviewer use the [release rubric](evals.md#recommended-release-checks) to judge empathy, autonomy and the clinical boundary.
- In Settings choose `America/Chicago`, opt in to a weekly check-in near the current local time and save. Close all browser contexts before the due time and wait for the scheduled worker. Verify one eligible email arrives in the fictional inbox with the Coach Jack link and generic text. Inspect redacted Convex and Resend evidence for delivery and ensure app logs omit message text and record contents. Record counts, outcomes and timestamps without pasting addresses, session state, prompts, provider payloads or secrets into the release evidence.

Record hosted checks as passed, failed or blocked, with the setup required for each blocked check. Complete the browser, account, provider privacy, live coaching and delivery checks before production publication. The local suite and test discovery are independent of the hosted acceptance results.

## Release after hosted acceptance

Configure the authorized production deployment with its own Google callback URI, frontend origin, provider settings and invitations. Confirm provider and retention disclosures for production as well. On the selected project run `npx @convex-dev/static-hosting deploy` to build against production, deploy Convex and publish assets. Verify the production app and invitation gate.
