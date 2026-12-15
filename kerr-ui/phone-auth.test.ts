import { describe, expect, it, vi } from "vitest";
import { checkPhoneSession, detectPhoneLabel, pairWithCode, parsePhoneHash } from "./phone-auth";

describe("parsePhoneHash", () => {
  it("recognizes #phone with and without pairing code", () => {
    expect(parsePhoneHash("#phone")).toEqual({ isPhone: true, code: null });
    expect(parsePhoneHash("#phone&code=ABC-DEF")).toEqual({ isPhone: true, code: "ABC-DEF" });
    expect(parsePhoneHash("#phone?code=123-456")).toEqual({ isPhone: true, code: "123-456" });
    expect(parsePhoneHash("#approvals")).toEqual({ isPhone: false, code: null });
    expect(parsePhoneHash("")).toEqual({ isPhone: false, code: null });
  });
});

describe("detectPhoneLabel", () => {
  it("identifies iPhone and Android user agents", () => {
    expect(detectPhoneLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone");
    expect(detectPhoneLabel("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe("Android Phone");
    expect(detectPhoneLabel("")).toBe("Mobile Browser");
  });
});

describe("pairWithCode & checkPhoneSession", () => {
  it("exchanges pairing code with cookie:true and reports session state", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/auth/pair") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { code?: string; cookie?: boolean; label?: string };
        expect(parsed).toEqual({ code: "ABC-DEF", cookie: true, label: "iPhone" });
        return new Response(JSON.stringify({ session: { label: "iPhone" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ session: { label: "iPhone" } }), { status: 200 });
    }) as unknown as typeof fetch;

    const paired = await pairWithCode("ABC-DEF", "iPhone", fetchMock);
    expect(paired).toEqual({ ok: true, label: "iPhone" });

    const session = await checkPhoneSession(fetchMock);
    expect(session).toEqual({ authenticated: true, label: "iPhone" });
  });

  it("returns clear error when pairing code is rejected", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "Code expired" }), { status: 401 })) as unknown as typeof fetch;
    const paired = await pairWithCode("BAD-COD", "iPhone", fetchMock);
    expect(paired).toEqual({ ok: false, error: "Code expired" });
  });
});
