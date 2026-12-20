import type enCatalog from "./en.json";

export type LocaleKey = keyof typeof enCatalog;
export type LocalePack = Partial<Record<LocaleKey, string>>;

/** Mutable English catalog populated on demand by `loadLocalePack` (and synchronously in tests). */
export const en: Record<LocaleKey, string> = {} as Record<LocaleKey, string>;

const packLoaders = {
  en: () => import("./en.json"),
  de: () => import("./de.json"),
  es: () => import("./es.json"),
  fr: () => import("./fr.json"),
  hi: () => import("./hi.json"),
  id: () => import("./id.json"),
  ja: () => import("./ja.json"),
  "pt-br": () => import("./pt-br.json"),
  zh: () => import("./zh.json"),
  "zh-tw": () => import("./zh-tw.json"),
  uk: () => import("./uk.json"),
  vi: () => import("./vi.json"),
  tr: () => import("./tr.json"),
  pl: () => import("./pl.json"),
  ru: () => import("./ru.json"),
  it: () => import("./it.json"),
  ko: () => import("./ko.json"),
  th: () => import("./th.json"),
  fa: () => import("./fa.json"),
} satisfies Record<string, () => Promise<{ default: LocalePack }>>;

export type PackName = keyof typeof packLoaders;

/** Every language tag the app answers to, and the pack it shows. */
export const localePacks: Readonly<Record<string, PackName>> = {
  en: "en",
  de: "de",
  es: "es",
  fr: "fr",
  hi: "hi",
  id: "id",
  ja: "ja",
  pt: "pt-br",
  "pt-br": "pt-br",
  zh: "zh",
  "zh-hant": "zh-tw",
  "zh-hk": "zh-tw",
  "zh-mo": "zh-tw",
  "zh-tw": "zh-tw",
  uk: "uk",
  vi: "vi",
  tr: "tr",
  pl: "pl",
  ru: "ru",
  it: "it",
  ko: "ko",
  th: "th",
  fa: "fa",
};

/** The packs this page has loaded, under every tag that shows them: English, and each one loadLocalePack fetched. */
export const locales: Record<string, LocalePack> = { en };

let enLoaded = false;
let enPending: Promise<LocalePack> | null = null;

export function isEnglishLoaded(): boolean {
  return enLoaded;
}

export function hydrateEnglishPack(pack: LocalePack): void {
  Object.assign(en, pack);
  locales.en = en;
  enLoaded = true;
}

function ensureEnglishPack(): Promise<LocalePack> {
  if (enLoaded) return Promise.resolve(en);
  enPending ??= packLoaders.en().then((mod) => {
    hydrateEnglishPack(mod.default);
    return en;
  }).catch((err) => {
    enPending = null;
    throw err;
  });
  return enPending;
}

export async function loadLocalePack(tag: string): Promise<LocalePack | undefined> {
  const name = localePacks[tag];
  if (!name || name === "en") return ensureEnglishPack();
  if (locales[tag]) {
    await ensureEnglishPack();
    return locales[tag];
  }
  // Start both fetches in parallel, but always settle English first so fallback strings are ready even if `name` fails.
  const enReady = ensureEnglishPack();
  const targetReady = packLoaders[name]();
  targetReady.catch(() => undefined);
  await enReady;
  const loaded = await targetReady;
  const pack: LocalePack = loaded.default;
  for (const [alias, shown] of Object.entries(localePacks)) if (shown === name) locales[alias] ??= pack;
  return pack;
}

export const localeChoices: ReadonlyArray<{ code: string; label: string }> = [
  { code: "en", label: "English" },
  { code: "de", label: "Deutsch" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "hi", label: "हिन्दी" },
  { code: "id", label: "Bahasa Indonesia" },
  { code: "ja", label: "日本語" },
  { code: "pt-br", label: "Português (Brasil)" },
  { code: "zh", label: "简体中文" },
  { code: "zh-tw", label: "繁體中文（台灣）" },
  { code: "uk", label: "Українська" },
  { code: "vi", label: "Tiếng Việt" },
  { code: "tr", label: "Türkçe" },
  { code: "pl", label: "Polski" },
  { code: "ru", label: "Русский" },
  { code: "it", label: "Italiano" },
  { code: "ko", label: "한국어" },
  { code: "th", label: "ไทย" },
  { code: "fa", label: "فارسی" },
];
