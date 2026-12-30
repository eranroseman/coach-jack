import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { ConvexReactClient } from "convex/react";
import { createRoot } from "react-dom/client";
import { api } from "../convex/_generated/api";
import AppRoutes from "./AppRoutes";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const convexUrl: string | undefined = import.meta.env.VITE_CONVEX_URL;

if (convexUrl) {
  const client = new ConvexReactClient(convexUrl);
  root.render(
    <ConvexAuthProvider client={client} api={api.auth}>
      <AppRoutes />
    </ConvexAuthProvider>,
  );
} else {
  root.render(
    <main className="app-shell">
      <header className="app-header">
        <h1>Coach Jack</h1>
      </header>
      <p role="alert">The app hasn’t been connected to its backend.</p>
    </main>,
  );
}
