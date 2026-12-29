export function isConvexDeploymentName(name: unknown): name is string;
export function convexCloudUrl(target: string): string;
export function liveConvexTarget(): {
  target: string;
  siteUrl: string;
  cloudUrl: string;
};
export function isScopedDeployKey(key: unknown, target: string): key is string;
export function convexCommandEnvironment(deployKey?: string): NodeJS.ProcessEnv;
