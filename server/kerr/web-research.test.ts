import { describe, expect, it } from "vitest";
import { cleanPublicUrl, parseDuckDuckGoHtml, searchWebSources } from "./web-research.ts";

describe("web research source retrieval", () => {
  it("unwraps DuckDuckGo redirect URLs and blocks private/loopback hosts", () => {
    expect(cleanPublicUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs")).toEqual({
      url: "https://example.com/docs",
      domain: "example.com",
    });
    expect(cleanPublicUrl("http://127.0.0.1:49374/secret")).toBeNull();
    expect(cleanPublicUrl("http://localhost:3000/api")).toBeNull();
    expect(cleanPublicUrl("http://192.168.1.5/admin")).toBeNull();
    expect(cleanPublicUrl("file:///C:/Windows/System32")).toBeNull();
  });

  it("parses DuckDuckGo HTML results into numbered WebSources", () => {
    const html = `
      <div class="result results_links">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freact.dev%2Flearn">React &amp; Docs</a>
        <a class="result__snippet">Official <b>React</b> documentation for hooks and components.</a>
      </div>
      <div class="result results_links">
        <a class="result__a" href="https://vitejs.dev/guide/">Vite Guide</a>
        <div class="result__snippet">Next generation frontend tooling.</div>
      </div>
    `;
    const hits = parseDuckDuckGoHtml(html, 5);
    expect(hits).toEqual([
      { id: "W1", title: "React & Docs", url: "https://react.dev/learn", domain: "react.dev", snippet: "Official React documentation for hooks and components." },
      { id: "W2", title: "Vite Guide", url: "https://vitejs.dev/guide/", domain: "vitejs.dev", snippet: "Next generation frontend tooling." },
    ]);
  });

  it("falls back to Wikipedia when DuckDuckGo returns no hits", async () => {
    const fakeFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes("duckduckgo")) return new Response("<html></html>", { status: 200 });
      return new Response(JSON.stringify({
        query: { search: [{ title: "Quantum computing", snippet: "Uses <span>qubits</span> to compute." }] },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const hits = await searchWebSources("quantum computing", { fetchFn: fakeFetch, env: {} });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id: "W1", title: "Quantum computing", domain: "en.wikipedia.org" });
  });
});
