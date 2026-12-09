// @vitest-environment jsdom
// The Timeline in a browser-like page, with the API faked: the "Show trends for" dropdown, the Why?
// a click sends, and the highlighted lines each mode keeps.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANDS, LATEST_WAVE, LATEST_YEAR_START, METRICS, WAVES, brandName, type Metric } from "../../../lib/domain.ts";
import type { FunnelItem, FunnelParams } from "../api.ts";
import { ViewContext, initialState, type ViewState } from "../state.ts";
import { ASK, type AskDetail } from "../useAsync.ts";
import { Timeline } from "./Timeline.tsx";

// Every brand's funnel, flat over the dashboard's year (Dec 2025 – Nov 2026) except consideration, which falls 11 points (a real change).
const BASE: Record<Metric, number> = { PROMPTED_AWARENESS: 0.8, CONSIDERATION: 0.4, INVESTIGATION: 0.2, USAGE: 0.15, PREFERENCE: 0.1 };
const fake = vi.hoisted(() => ({ funnel: vi.fn() }));
function series(p: FunnelParams): FunnelItem[] {
  const [from, to] = [WAVES.indexOf(p.start_period), WAVES.indexOf(p.end_period)];
  return (p.brand_ids ?? []).flatMap((brand_id, b) =>
    (p.metrics ?? []).flatMap((metric) =>
      Array.from({ length: to - from + 1 }, (_, k) => {
        const percent = BASE[metric] - b * 0.01 - (metric === "CONSIDERATION" ? 0.01 * (from + k - LATEST_YEAR_START) : 0);
        return {
          period: WAVES[from + k], brand_id, brand_name: brandName(brand_id), is_account_brand: brand_id === "tesla", metric, change: null,
          value: { percent }, precision: { n_eff: 2000, ci: [percent - 0.02, percent + 0.02], moe: 0.02 }, sample: { size: 2000, indicator: "RELIABLE" },
        } as unknown as FunnelItem;
      }),
    ),
  );
}
vi.mock("../api.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.ts")>();
  const pending = () => new Promise(() => {});
  return {
    ...actual,
    api: { ...actual.api, funnel: fake.funnel },
    // No milestones; anything else (reliability, campaign lists) just keeps loading.
    labs: new Proxy({}, { get: (_t, name) => (name === "events" ? async () => [] : pending) }),
  };
});

function Page({ init }: { init?: Partial<ViewState> }) {
  const [state, setState] = useState<ViewState>(() => ({ ...initialState("cv_test"), ...init }));
  const set = useCallback((patch: Partial<ViewState>) => setState((s) => ({ ...s, ...patch })), []);
  return (
    <ViewContext.Provider value={{ state, set, kind: "trend" }}>
      <Timeline />
    </ViewContext.Provider>
  );
}

const asked: AskDetail[] = [];
const onAsk = (e: Event) => asked.push((e as CustomEvent<AskDetail>).detail);
beforeEach(() => {
  // The Timeline keeps its address in step with the view, so each test starts from a plain one.
  window.history.replaceState(null, "", "#/funnel/timeline");
  fake.funnel.mockImplementation(async (_id: string, p: FunnelParams) => series(p));
  asked.length = 0;
  window.addEventListener(ASK, onAsk);
});
afterEach(() => {
  window.removeEventListener(ASK, onAsk);
  cleanup();
  vi.clearAllMocks();
});

const STAGES = ["Awareness", "Consideration", "Investigation", "Usage", "Preference"];
/** Opens a dropdown and returns its menu (jsdom has no stylesheet, so closed-but-mounted menus elsewhere still count as shown). */
function open(trigger: HTMLElement) {
  fireEvent.click(trigger);
  return within(trigger.parentElement!.querySelector<HTMLElement>("[role=menu]")!);
}
/** "Show trends for: …" → a choice in its menu, then wait for the card to show it. */
async function showTrendsFor(current: string, choice: string, title: string) {
  fireEvent.click(open(screen.getByRole("button", { name: current })).getByRole("menuitem", { name: choice }));
  await screen.findByRole("heading", { level: 2, name: title });
}
/** A legend row's toggle (its text ends with the line's name). */
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("li > button[aria-pressed]")].find((b) => b.textContent?.endsWith(name))!;
/** The filter row's Brand (Find campaigns has one too, further down the page). */
const brandFilter = () => screen.getAllByRole("button", { name: /^Brand\s*[A-Z]/ })[0];
const lastQuery = () => fake.funnel.mock.calls.at(-1)![1] as FunnelParams;

describe("the Timeline's Show trends for", () => {
  it("switches between one metric for every brand and Full funnel for one brand", async () => {
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    expect(lastQuery()).toMatchObject({ brand_ids: BRANDS.map((b) => b.id), metrics: ["PROMPTED_AWARENESS"] });
    const menu = open(screen.getByRole("button", { name: "Awareness" }));
    expect(menu.getByText("View for one brand")).toBeTruthy();
    expect(menu.getByText("View for all brands")).toBeTruthy();
    expect(menu.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Full funnel", ...STAGES]);
    fireEvent.click(menu.getByRole("menuitem", { name: "Full funnel" }));

    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for Tesla" });
    expect(lastQuery()).toMatchObject({ brand_ids: ["tesla"], metrics: [...METRICS] });
    // The Brands filter becomes one Brand; the legend lists the stages, top of the funnel first.
    expect(brandFilter().textContent).toBe("BrandTesla");
    expect(screen.queryByRole("button", { name: /^Brands/ })).toBeNull();
    expect(STAGES.map((s) => row(s).textContent)).toEqual(["80%Awareness", "29%Consideration", "20%Investigation", "15%Usage", "10%Preference"]);

    await showTrendsFor("Full funnel", "Usage", "Usage over time");
    expect(lastQuery()).toMatchObject({ brand_ids: BRANDS.map((b) => b.id), metrics: ["USAGE"] });
    expect(screen.getByRole("button", { name: /^Brands/ })).toBeTruthy();
  });

  it("keeps showing the last chart, faded, until the next one arrives", async () => {
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    let release = () => {};
    fake.funnel.mockImplementationOnce((_id: string, p: FunnelParams) => new Promise((r) => { release = () => r(series(p)); }));
    fireEvent.click(open(screen.getByRole("button", { name: "Awareness" })).getByRole("menuitem", { name: "Full funnel" }));
    // The controls say Full funnel at once; the card still shows every brand's awareness, marked as updating.
    expect(screen.getByRole("button", { name: "Full funnel" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Awareness over timeUpdating…");
    expect(row("Toyota")).toBeTruthy();
    release();
    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for Tesla" });
    expect(row("Usage")).toBeTruthy();
  });

  it("asks Why? about the point's own brand and metric", async () => {
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    await showTrendsFor("Awareness", "Full funnel", "Full funnel over time for Tesla");
    fireEvent.click(open(brandFilter()).getByRole("menuitem", { name: /BYD/ }));
    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for BYD" });

    // Only consideration moved, so only it has a Why?.
    expect(screen.getAllByRole("button", { name: /^Why did/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Why did Consideration fall? Ask AI"]);
    fireEvent.click(screen.getByRole("button", { name: "Why did Consideration fall? Ask AI" }));
    expect(asked.at(-1)!.call).toMatchObject({ name: "diagnose_change", input: { brand_id: "byd", metric: "CONSIDERATION", from_period: WAVES[LATEST_YEAR_START], end_period: WAVES[LATEST_WAVE] } });
    expect(asked.at(-1)!.question).toMatch(/^Why did BYD's consideration fall 11 points/);

    await showTrendsFor("Full funnel", "Consideration", "Consideration over time");
    fireEvent.click(screen.getByRole("button", { name: "Why did Kia fall? Ask AI" }));
    expect(asked.at(-1)!.call).toMatchObject({ input: { brand_id: "kia", metric: "CONSIDERATION" } });
  });

  it("Summarize asks Ask AI about the view on screen, with its summarize_trend call", async () => {
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(asked.at(-1)).toEqual({
      question: `Summarize this view: Awareness, Dec 2025 — Nov 2026, 3-month average, all demographics, ${BRANDS.length} brands.`,
      call: {
        name: "summarize_trend",
        input: { show: "PROMPTED_AWARENESS", brand_ids: BRANDS.map((b) => b.id), filters: [], start_period: WAVES[LATEST_YEAR_START], end_period: WAVES[LATEST_WAVE], smoothing: "3mo" },
      },
    });
    await showTrendsFor("Awareness", "Full funnel", "Full funnel over time for Tesla");
    fireEvent.click(open(brandFilter()).getByRole("menuitem", { name: /BYD/ }));
    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for BYD" });
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(asked.at(-1)!.question).toBe("Summarize this view: Full funnel for BYD, Dec 2025 — Nov 2026, 3-month average, all demographics.");
    expect(asked.at(-1)!.call).toMatchObject({ name: "summarize_trend", input: { show: "FULL_FUNNEL", brand_id: "byd" } });
  });

  it("can't Summarize a chart of one month, and says why", async () => {
    render(<Page init={{ trend: { months: 12, to: 0, rolling: 3 } }} />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    const button = screen.getByRole("button", { name: "Summarize" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("One month shown: pick a longer rolling period to summarise a change");
    fireEvent.click(button);
    expect(asked).toEqual([]);
  });

  it("keeps each mode's highlighted lines when switching back", async () => {
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Awareness over time" });
    expect(row("Tesla").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(row("BYD"));
    expect(row("BYD").getAttribute("aria-pressed")).toBe("true");

    await showTrendsFor("Awareness", "Full funnel", "Full funnel over time for Tesla");
    expect(STAGES.map((s) => row(s).getAttribute("aria-pressed"))).toEqual(["true", "true", "true", "true", "true"]);
    fireEvent.click(row("Usage"));
    expect(row("Usage").getAttribute("aria-pressed")).toBe("false");

    await showTrendsFor("Full funnel", "Awareness", "Awareness over time");
    await waitFor(() => expect(row("BYD").getAttribute("aria-pressed")).toBe("true"));
    expect(row("Tesla").getAttribute("aria-pressed")).toBe("true");
    expect(row("Kia").getAttribute("aria-pressed")).toBe("false");

    await showTrendsFor("Awareness", "Full funnel", "Full funnel over time for Tesla");
    expect(row("Usage").getAttribute("aria-pressed")).toBe("false");
    expect(row("Preference").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("the Timeline's address", () => {
  /** A new link in this tab without a remount (the same `open`, or pasted), as the browser sends it. */
  const follow = (hash: string) => act(() => {
    window.history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  const query = () => new URLSearchParams(window.location.hash.split("?")[1]);

  it("reads a new link whole: a Full funnel brand never turns into a highlight on a metric", async () => {
    window.history.replaceState(null, "", "#/funnel/timeline?show=full-funnel&brand=audi&open=Y1");
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Full funnel over time for Audi" });
    follow("#/funnel/timeline?metric=CONSIDERATION&open=Y1");
    await screen.findByRole("heading", { level: 2, name: "Consideration over time" });
    expect(row("Audi").getAttribute("aria-pressed")).toBe("false");
    expect(row("Tesla").getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps up with the view, so a reload reopens it, and keeps Ask AI's open", async () => {
    window.history.replaceState(null, "", "#/funnel/timeline?metric=CONSIDERATION&brand=byd&open=Z9");
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Consideration over time" });
    await waitFor(() => expect(query().get("lines")).toBe("tesla,byd"));
    expect([query().get("metric"), query().get("to"), query().get("rolling"), query().get("open")]).toEqual(["CONSIDERATION", "2026-11", "3", "Z9"]);

    await showTrendsFor("Consideration", "Full funnel", "Full funnel over time for Tesla");
    await waitFor(() => expect(query().get("show")).toBe("full-funnel"));
    expect([query().get("brand"), query().get("metric"), query().get("lines")]).toEqual(["tesla", null, METRICS.join(",")]);

    await showTrendsFor("Full funnel", "Usage", "Usage over time");
    await waitFor(() => expect(query().get("metric")).toBe("USAGE"));
    expect([query().get("show"), query().get("lines"), query().get("open")]).toEqual([null, "tesla,byd", "Z9"]);
  });

  it("still follows a link pasted again after the address has moved on", async () => {
    const link = "#/funnel/timeline?metric=PREFERENCE&lines=tesla&months=12&to=2026-11&rolling=3";
    window.history.replaceState(null, "", link);
    render(<Page />);
    await screen.findByRole("heading", { level: 2, name: "Preference over time" });
    await showTrendsFor("Preference", "Usage", "Usage over time");
    follow(link);
    await screen.findByRole("heading", { level: 2, name: "Preference over time" });
  });
});
