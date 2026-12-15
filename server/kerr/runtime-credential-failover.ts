import { httpStatusOf } from "../drivers/engine-errors.ts";

export type CredentialFailureStatus = 401 | 402 | 429;

/** Reads a credential refusal from an engine's own failure text. A 401(k) mention is not a sign-in failure. */
export function credentialFailureStatus(text: string): CredentialFailureStatus | null {
  const status = httpStatusOf(text);
  if (status === 401 || status === 402 || status === 429) return status;
  const withoutRetirementAccount = text.replace(/\b401\(k\)/gi, "");
  const match = /(?:^|[^\d])(401|402|429)(?!\d)/.exec(withoutRetirementAccount);
  if (!match) return null;
  return Number(match[1]) as CredentialFailureStatus;
}

export interface RuntimeCredentialRotationInput {
  /** Stable identity of the failed turn's user message, so a retry cannot repeat it. */
  key: string;
  providerId: string;
  failureText: string;
  noteFailure(providerId: string, failure: { status: CredentialFailureStatus; message: string }): string | null;
  hasNext(): boolean;
  reload(): Promise<void>;
  retry(): Promise<boolean>;
}

export type RuntimeCredentialRotation =
  | "retried"
  | "not-credential-failure"
  | "no-key"
  | "no-next-key"
  | "already-retried"
  | "reload-failed"
  | "retry-skipped";

/** One process-local retry per failed user message. The caller reloads the provider and retries the same turn state. */
const attempted = new Set<string>();

export async function rotateRuntimeCredential(input: RuntimeCredentialRotationInput): Promise<RuntimeCredentialRotation> {
  const status = credentialFailureStatus(input.failureText);
  if (!status) return "not-credential-failure";
  if (attempted.has(input.key)) return "already-retried";
  const marked = input.noteFailure(input.providerId, { status, message: input.failureText.slice(0, 200) });
  if (!marked) return "no-key";
  if (!input.hasNext()) return "no-next-key";
  attempted.add(input.key);
  if (attempted.size > 500) {
    const oldest = attempted.values().next().value;
    if (oldest !== undefined) attempted.delete(oldest);
  }
  try {
    await input.reload();
  } catch {
    return "reload-failed";
  }
  return await input.retry() ? "retried" : "retry-skipped";
}