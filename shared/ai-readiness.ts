export type AiReadiness = "ready" | "sign-in" | "install" | "checking" | "unavailable";

type ReadinessInput = {
  policy?: { reason: string };
  snapshot?: { state?: string; authenticated?: boolean; busy?: boolean; unverified?: boolean; missing?: boolean; installing?: boolean; authenticationUnavailableReason?: string };
};

export function aiReadiness({ snapshot, policy }: ReadinessInput): AiReadiness {
  if (policy || snapshot?.authenticationUnavailableReason) return "unavailable";
  if (!snapshot || snapshot.busy || snapshot.unverified || snapshot.installing) return "checking";
  if (snapshot.missing) return "install";
  if (snapshot.authenticated === false) return "sign-in";
  return snapshot.state === "available" ? "ready" : "unavailable";
}
