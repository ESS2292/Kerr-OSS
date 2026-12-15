/** Kerr's PostHog project key, a write-only public key set at build time (`VITE_KERR_POSTHOG_KEY`). Kerr ships without
 * one: the page then never loads posthog-js, every event is dropped and the usage analytics switch is not shown. */
export const analyticsKey = (): string => import.meta.env.VITE_KERR_POSTHOG_KEY ?? "";

/** Whether this build has somewhere to send usage analytics. */
export const analyticsAvailable = (): boolean => analyticsKey() !== "";
