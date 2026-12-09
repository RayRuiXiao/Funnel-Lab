// @vitest-environment jsdom
// The whole app in a browser-like page, with the API faked, following links for real: the address
// changes, the browser fires hashchange, and App, the page and Ask AI react as they do in a browser.
// A link must open exactly its view (page, metric, period, filters), even when it differs from what's
// on screen, and the Timeline's own address must never overwrite a link on its way in.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANDS, WAVES, brandName, type Metric } from "../../lib/domain.ts";
import type { ChatReply, FunnelItem, FunnelParams } from "./api.ts";
import { App } from "./App.tsx";

const fake = vi.hoisted(() => ({ funnel: vi.fn(), chat: vi.fn() }));
function series(p: FunnelParams): FunnelItem[] {
  const [from, to] = [WAVES.indexOf(p.start_period), WAVES.indexOf(p.end_period)];
  return (p.brand_ids ?? []).flatMap((brand_id, b) =>
    (p.metrics ?? []).flatMap((metric: Metric) =>
      Array.from({ length: to - from + 1 }, (_, k) => {
        const percent = 0.5 - b * 0.02;
        return {
          period: WAVES[from + k], brand_id, brand_name: brandName(brand_id), is_account_brand: brand_id === "tesla", metric, change: null,
          value: { percent }, precision: { n_eff: 2000, ci: [percent - 0.02, percent + 0.02], moe: 0.02 }, sample: { size: 2000, indicator: "RELIABLE" },
        } as unknown as FunnelItem;
      }),
    ),
  );
}
vi.mock("./api.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api.ts")>();
  const pending = () => new Promise(() => {});
  const view = { id: "cv_test", brand: { id: "tesla", name: "Tesla" }, category: { id: "new-cars", name: "New cars" }, geography: { id: "nz", name: "New Zealand" } };
  return {
    ...actual,
    api: { ...actual.api, categoryViews: async () => [view], funnel: fake.funnel },
    api2: new Proxy({}, { get: () => pending }),
    labs: new Proxy({}, { get: (_t, name) => (name === "events" ? async () => [] : pending) }),
    chatApi: { send: fake.chat },
  };
});

beforeAll(() => {
  // What jsdom doesn't have.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  fake.funnel.mockImplementation(async (_id: string, p: FunnelParams) => series(p));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Starts the app at an address, as a fresh page load does. */
async function openAt(hash: string, heading: string | RegExp) {
  window.history.replaceState(null, "", hash);
  render(<App />);
  await screen.findByRole("heading", { level: 2, name: heading }, { timeout: 3000 });
}
/** Follows a link in this tab: the browser changes the address, then fires hashchange. */
const follow = (hash: string) => { window.location.hash = hash; };
const address = () => new URLSearchParams(decodeURIComponent(window.location.hash.split("?")[1] ?? ""));
const filteredBy = () => [...document.querySelectorAll("p")].find((p) => p.textContent?.startsWith("Filtered by"))?.textContent?.replace(/\s+/g, " ");
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("li > button[aria-pressed]")].find((b) => b.textContent?.endsWith(name))!;
const lastQuery = () => fake.funnel.mock.calls.at(-1)![1] as FunnelParams;

describe("links opened in a running app", () => {
  it("opens an Ask AI view whose metric, brand, filters and period differ from the screen, on the first click", async () => {
    await openAt("#/funnel/timeline?metric=CONSIDERATION", "Consideration over time");
    const reply: ChatReply = {
      reply: "Investigation fell among people in Auckland.", tool_calls: [], pending_boost: null, model: "test",
      views: [{ page: "funnel/timeline", label: "Open Timeline · Investigation · Auckland", metric: "INVESTIGATION", brand: "byd", filters: ["Region:Auckland"], end_period: "2026-10-01", smoothing: "6mo" }],
    };
    fake.chat.mockResolvedValue(reply);
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    const input = await screen.findByRole("textbox", { name: "Your question" });
    fireEvent.change(input, { target: { value: "Why did investigation fall in Auckland?" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(await screen.findByRole("button", { name: /Open Timeline · Investigation · Auckland/ }));

    await screen.findByRole("heading", { level: 2, name: "Investigation over time" });
    await waitFor(() => expect(lastQuery()).toMatchObject({ metrics: ["INVESTIGATION"], filters: ["Region:Auckland"], end_period: "2026-10-01", smoothing: "6mo" }));
    expect(filteredBy()).toMatch(/Filtered by: .*— Oct 2026 \| Auckland \|/);
    expect(row("BYD").getAttribute("aria-pressed")).toBe("true");
    // The address is the answer's view, not the one on screen before.
    await waitFor(() => expect(address().get("metric")).toBe("INVESTIGATION"));
    expect([address().getAll("filter"), address().get("to"), address().get("rolling")]).toEqual([["Region:Auckland"], "2026-10", "6"]);
  });

  it("applies a link pasted on the Timeline: its metric and its filter", async () => {
    await openAt("#/funnel/timeline?metric=CONSIDERATION", "Consideration over time");
    follow("#/funnel/timeline?metric=PROMPTED_AWARENESS&lines=tesla&months=12&to=2026-11&rolling=3&filter=Region:Auckland");
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    await waitFor(() => expect(lastQuery()).toMatchObject({ metrics: ["PROMPTED_AWARENESS"], filters: ["Region:Auckland"] }));
    expect(filteredBy()).toMatch(/\| Auckland \|/);
    expect(address().get("metric")).toBe("PROMPTED_AWARENESS");
  });

  it("opens a Full funnel link from another page with its own period and filters", async () => {
    await openAt("#/funnel/overview", "Tesla's funnel");
    follow("#/funnel/timeline?show=full-funnel&brand=byd&months=6&to=2026-10&rolling=1&filter=Gender:Female&filter=Region:Auckland");
    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for BYD" });
    await waitFor(() => expect(lastQuery()).toMatchObject({ brand_ids: ["byd"], start_period: "2026-05-01", end_period: "2026-10-01", smoothing: "1mo" }));
    expect(lastQuery().filters).toEqual(["Gender:Female", "Region:Auckland"]);
    expect(filteredBy()).toMatch(/Filtered by: May 2026 — Oct 2026 \| Female, Auckland \|/);
    expect([address().get("show"), address().get("brand"), address().get("months"), address().get("rolling")]).toEqual(["full-funnel", "byd", "6", "1"]);
  });

  it("keeps the Timeline as it is when its tab is clicked after an Ask AI link", async () => {
    await openAt("#/funnel/timeline", "Awareness over time");
    follow("#/funnel/timeline?metric=USAGE&lines=tesla&open=1");
    await screen.findByRole("heading", { level: 2, name: "Usage over time" });
    fireEvent.click(row("BYD")); // something changed after the link
    await waitFor(() => expect(address().get("lines")).toBe("tesla,byd"));
    follow("#/funnel/timeline"); // the Timeline tab: no `open`, so no fresh page
    await waitFor(() => expect(address().get("open")).toBeNull());
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Usage over time");
    expect(row("BYD").getAttribute("aria-pressed")).toBe("true");
    expect(address().get("lines")).toBe("tesla,byd");
  });

  it("keeps a page opened by a link in step with its filters, so Back or a reload doesn't bring the link's back", async () => {
    await openAt("#/funnel/overview", "Tesla's funnel");
    follow("#/conversion?from=2026-06&to=2026-11&filter=Region:Auckland&open=2");
    await waitFor(() => expect(filteredBy()).toMatch(/\| Auckland \|/));
    fireEvent.click(screen.getByRole("button", { name: /^Demographics/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address().getAll("filter")).toEqual([]));
    expect([address().get("from"), address().get("to"), address().get("open")]).toEqual(["2026-06", "2026-11", "2"]);
    // A tab to another page keeps the view, and that page's address carries it too (so Forward to it is consistent).
    follow("#/funnel/overview");
    await screen.findByRole("heading", { level: 2, name: "Tesla's funnel" });
    await waitFor(() => expect([address().get("from"), address().get("to"), address().getAll("filter")]).toEqual(["2026-06", "2026-11", []]));
  });

  it("keeps the address in step after the Timeline tab is clicked, so a reload keeps the view", async () => {
    await openAt("#/funnel/timeline?metric=USAGE&lines=tesla,kia", "Usage over time");
    follow("#/funnel/timeline");
    await waitFor(() => expect(address().get("metric")).toBe("USAGE"));
    expect(address().get("lines")).toBe("tesla,kia");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Usage over time");
    expect(BRANDS.length).toBeGreaterThan(2);
  });
});
