import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference as ref } from "convex/server";

export async function withLocalAccount<T>(
  role: string,
  run: (client: ConvexHttpClient) => Promise<T>,
) {
  const url = process.env.LOCAL_ACCEPTANCE_CLOUD_URL;
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url))
    throw new Error("Expected a local acceptance backend.");
  const client = new ConvexHttpClient(url, {
    logger: false,
    fetch: (request, options) =>
      fetch(request, { ...options, redirect: "error" }),
  });
  const accounts = JSON.parse(process.env.LOCAL_ACCEPTANCE_ACCOUNTS ?? "{}");
  const session = await client.mutation(
    ref<"mutation">("acceptanceAuth:signInWithUsernamePassword"),
    accounts[role],
  );
  if (session.status !== "complete") throw new Error("Local sign-in failed.");
  const { accessToken, refreshToken } = session.tokens;
  try {
    client.setAuth(accessToken);
    return await run(client);
  } finally {
    await client.mutation(ref<"mutation">("auth:signOut"), { refreshToken });
  }
}

export async function expireLocalConsent() {
  await withLocalAccount("consent", (client) =>
    client.mutation(ref<"mutation">("localFixtures:expireConsent"), {}),
  );
}
