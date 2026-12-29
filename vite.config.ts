import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function releaseMarker(): Plugin {
  return {
    name: "coach-jack-release-marker",
    apply: "build",
    generateBundle() {
      const appCommit = process.env.COACH_JACK_RELEASE_SHA;
      if (appCommit === undefined) return;
      if (!/^[a-f0-9]{40}$/.test(appCommit)) {
        throw new Error("Invalid build release SHA.");
      }
      this.emitFile({
        type: "asset",
        fileName: "release.json",
        source: JSON.stringify({ version: 1, appCommit }),
      });
    },
  };
}

export default defineConfig({ plugins: [react(), releaseMarker()] });
