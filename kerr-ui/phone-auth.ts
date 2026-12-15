// Pairing & session helpers for the Kerr Phone web app (#phone).
// Strictly same-origin cookie auth: pairing codes are stripped from location.hash immediately and exchanged once.

export interface PhoneHashState {
  isPhone: boolean;
  code: string | null;
}

export function parsePhoneHash(hash: string): PhoneHashState {
  const clean = hash.trim();
  if (clean === "#phone") return { isPhone: true, code: null };
  if (!clean.startsWith("#phone&") && !clean.startsWith("#phone?")) {
    return { isPhone: false, code: null };
  }
  const query = clean.slice("#phone".length + 1);
  const params = new URLSearchParams(query);
  const raw = params.get("code")?.trim() ?? "";
  return { isPhone: true, code: raw || null };
}

export function detectPhoneLabel(userAgent: string): string {
  const ua = userAgent || "";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android Phone";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac Browser";
  if (/Windows/i.test(ua)) return "Windows Browser";
  return "Mobile Browser";
}

export async function checkPhoneSession(fetchFn: typeof fetch = fetch): Promise<{ authenticated: boolean; label: string | null }> {
  try {
    const res = await fetchFn("/api/auth/session", { credentials: "same-origin" });
    if (!res.ok) return { authenticated: false, label: null };
    const body = (await res.json().catch(() => ({}))) as { session?: { label?: string } };
    return { authenticated: true, label: body.session?.label ?? null };
  } catch {
    return { authenticated: false, label: null };
  }
}

export async function pairWithCode(
  code: string,
  label: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; label: string } | { ok: false; error: string }> {
  const trimmed = code.trim();
  if (!trimmed) return { ok: false, error: "Enter the pairing code shown in Kerr on your computer." };
  try {
    const res = await fetchFn("/api/auth/pair", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: trimmed, cookie: true, label }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; session?: { label?: string } };
    if (!res.ok) {
      return { ok: false, error: typeof body.error === "string" ? body.error : `Pairing failed (${res.status})` };
    }
    return { ok: true, label: body.session?.label || label };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not reach Kerr on your computer." };
  }
}

export async function signOutPhone(fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn("/api/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: "{}",
  }).catch(() => undefined);
}
