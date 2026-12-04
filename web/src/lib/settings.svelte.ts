import { api, type Settings } from "./api";

/** Switchboard settings, loaded once and shared by every component. */
export const settings = $state<{ current: Settings | null; save: (patch: Partial<Settings>) => Promise<void> }>({
  current: null,
  async save(patch) {
    await api.saveSettings(patch);
    settings.current = { ...settings.current!, ...patch };
  },
});

api.settings().then((s) => (settings.current = s)).catch(() => {});
