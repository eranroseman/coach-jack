import { AcceptanceSignIn } from "./AcceptanceSignIn";
import App from "./App";

export default function AppRoutes() {
  return window.location.pathname === "/acceptance-sign-in" ? (
    <AcceptanceSignIn />
  ) : (
    <App />
  );
}
