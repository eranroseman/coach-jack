import { anyApi } from "convex/server";
import { ConvexReactClient } from "convex/react";
import type { api as Api } from "../../convex/_generated/api";
import { keepTrying } from "./retry";

// Only the types come from the backend, so none of its code ships in the app.
export const api = anyApi as unknown as typeof Api;

export class PhoneClient extends ConvexReactClient {
  override setAuth(
    ...[fetchToken, ...listeners]: Parameters<ConvexReactClient["setAuth"]>
  ) {
    super.setAuth(keepTrying(fetchToken), ...listeners);
  }
}
