const liveCoachSite = "https://graceful-hedgehog-203.convex.site";

export function isConvexDeploymentName(name) {
  return (
    typeof name === "string" &&
    name === name.trim() &&
    name.length <= 63 &&
    /^[a-z]+-[a-z]+-[0-9]+$/.test(name)
  );
}

export function convexCloudUrl(target) {
  return `https://${target}.convex.cloud`;
}

export function liveConvexTarget() {
  const site = new URL(liveCoachSite);
  const suffix = ".convex.site";
  const target = site.hostname.slice(0, -suffix.length);
  if (
    !isConvexDeploymentName(target) ||
    liveCoachSite !== `https://${target}${suffix}`
  ) {
    throw new Error("The live binding must be a managed Convex site origin.");
  }
  return { target, siteUrl: liveCoachSite, cloudUrl: convexCloudUrl(target) };
}

export function isScopedDeployKey(key, target) {
  if (typeof key !== "string" || /\s/.test(key)) return false;
  const [scope, token, extra] = key.split("|");
  return (
    extra === undefined &&
    Boolean(token) &&
    (scope === `dev:${target}` || scope === `prod:${target}`)
  );
}

export function convexCommandEnvironment(deployKey = "") {
  const env = { ...process.env };
  // Empty shell values prevent the CLI from restoring selectors from dotenv files.
  for (const name of [
    "CONVEX_DEPLOYMENT",
    "CONVEX_DEPLOYMENT_TOKEN",
    "CONVEX_SELF_HOSTED_URL",
    "CONVEX_SELF_HOSTED_ADMIN_KEY",
    "CONVEX_DEPLOY_CONFIG",
    "CONVEX_OVERRIDE_ACCESS_TOKEN",
    "CONVEX_PROVISION_HOST",
  ]) {
    env[name] = "";
  }
  env.CONVEX_DEPLOY_KEY = deployKey;
  return env;
}
