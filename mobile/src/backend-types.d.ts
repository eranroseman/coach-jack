// The backend's test setup, which its generated types include, uses Vite's import.meta.glob.
interface ImportMeta {
  glob(pattern: string): Record<string, () => Promise<unknown>>;
}
