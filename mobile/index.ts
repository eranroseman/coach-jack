import { registerRootComponent } from "expo";
// After Expo installs its fetch, and before anything uses Convex.
import "./src/platform";
import App from "./App";

registerRootComponent(App);
