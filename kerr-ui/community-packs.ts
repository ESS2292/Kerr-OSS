// Community packs: agents, skills and routines other people share through Kerr's public repo, so the open-source
// community can add to Kerr without touching its core. The list is read straight from the repo, every pack is checked
// with the same validator as the built-in ones, and nothing installs until you press Install (routines arrive paused,
// connectors disconnected).
import { validatePack, type PackManifest } from "./packs";

/** community/packs/index.json in the public repo: { "packs": [PackManifest, ...] }. */
export const COMMUNITY_INDEX = "https://raw.githubusercontent.com/ESS2292/kerr/main/community/packs/index.json";
export const COMMUNITY_FOLDER = "https://github.com/ESS2292/kerr/tree/main/community/packs";

export type CommunityPacks = { packs: PackManifest[]; rejected: number; error: string | null };

/** The valid packs in an index; anything that fails validation is counted and left out. */
export function readIndex(body: unknown, builtInIds: ReadonlySet<string>): CommunityPacks {
  const list = body && typeof body === "object" && Array.isArray((body as { packs?: unknown }).packs) ? (body as { packs: unknown[] }).packs : null;
  if (!list) return { packs: [], rejected: 0, error: "The community list is not in the expected shape." };
  const packs: PackManifest[] = [];
  let rejected = 0;
  for (const item of list) {
    if (validatePack(item).ok && !builtInIds.has((item as PackManifest).id) && !packs.some((p) => p.id === (item as PackManifest).id)) packs.push(item as PackManifest);
    else rejected++;
  }
  return { packs, rejected, error: null };
}

export async function loadCommunityPacks(builtInIds: ReadonlySet<string>, fetcher: typeof fetch = fetch): Promise<CommunityPacks> {
  try {
    const response = await fetcher(COMMUNITY_INDEX, { cache: "no-store" });
    if (response.status === 404) return { packs: [], rejected: 0, error: null };
    if (!response.ok) return { packs: [], rejected: 0, error: `The community list could not load (${response.status}).` };
    return readIndex(await response.json(), builtInIds);
  } catch {
    return { packs: [], rejected: 0, error: "The community list could not load. Check the internet connection." };
  }
}
