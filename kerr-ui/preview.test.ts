import { describe, expect, it } from "vitest";
import { devUrls, previewUrl } from "./preview";

describe("preview", () => {
  it("finds the dev server addresses a command printed", () => {
    const out = "\u001b[32m  ➜  Local:   http://localhost:5173/\u001b[39m\n  ➜  Network: http://192.168.1.4:5173/\nready on http://0.0.0.0:3000.\nsee http://localhost:5173/";
    expect(devUrls(out)).toEqual(["http://localhost:3000", "http://localhost:5173/"]);
  });
  it("opens any http(s) address, local or deployed, and nothing else", () => {
    expect(previewUrl("5173")).toBe("http://localhost:5173/");
    expect(previewUrl("localhost:3000/app")).toBe("http://localhost:3000/app");
    expect(previewUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080/");
    expect(previewUrl("https://example.com")).toBe("https://example.com/");
    expect(previewUrl("myapp.vercel.app")).toBe("http://myapp.vercel.app/");
    expect(previewUrl("file:///C:/x.html")).toBeNull();
    expect(previewUrl("javascript:alert(1)")).toBeNull();
    expect(previewUrl("")).toBeNull();
  });
});
