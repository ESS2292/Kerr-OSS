// Every model family has one colour across Kerr: its Chats badge and reply lane, its trace in the title bar pulse line,
// its dot on the orbit around the Chats composer. Matched by name, so a profile's model, a chat seat's label and an
// engine id all land on the same family. Local or unknown models have no signature and fall back to a spread hue.

export interface Signature { family: string; hue: number; sat: number }

const FAMILIES: [RegExp, Signature][] = [
  [/claude|anthropic|opus|sonnet|haiku/i, { family: "Claude", hue: 22, sat: 78 }],
  [/chatgpt|openai|\bgpt|codex|\bo[134](-|\b)/i, { family: "ChatGPT", hue: 158, sat: 62 }],
  [/gemini|google|antigravity/i, { family: "Gemini", hue: 214, sat: 88 }],
  [/grok|\bxai\b|x\.ai/i, { family: "Grok", hue: 210, sat: 8 }],
  [/\bmeta\b|llama/i, { family: "Meta", hue: 236, sat: 72 }],
  [/deepseek/i, { family: "DeepSeek", hue: 198, sat: 80 }],
  [/qwen/i, { family: "Qwen", hue: 266, sat: 68 }],
  [/kimi|moonshot/i, { family: "Kimi", hue: 300, sat: 55 }],
  [/\bglm|z\.ai|zhipu/i, { family: "GLM", hue: 182, sat: 70 }],
  [/mistral|codestral/i, { family: "Mistral", hue: 44, sat: 92 }],
  [/\bmuse\b/i, { family: "Muse", hue: 332, sat: 70 }],
  [/copilot|github/i, { family: "GitHub", hue: 280, sat: 35 }],
];

export function signatureOf(text: string | null | undefined): Signature | null {
  if (!text) return null;
  for (const [pattern, signature] of FAMILIES) if (pattern.test(text)) return signature;
  return null;
}

/** A stable hue for anything without a signature: spread by position when given, else hashed from the name. */
export function spreadHue(text: string, index?: number): number {
  if (index !== undefined && index >= 0) return Math.round((195 + index * 137.508) % 360);
  let hash = 2166136261;
  for (const ch of text) { hash ^= ch.charCodeAt(0); hash = Math.imul(hash, 16777619) >>> 0; }
  return hash % 360;
}

/** The family's colour as CSS, at a given lightness (60 reads well as a line or dot on Kerr's dark canvas). */
export function signatureColor(text: string | null | undefined, lightness = 62, index?: number): string {
  const s = signatureOf(text);
  return s ? `hsl(${s.hue} ${s.sat}% ${lightness}%)` : `hsl(${spreadHue(text ?? "", index)} 70% ${lightness}%)`;
}
