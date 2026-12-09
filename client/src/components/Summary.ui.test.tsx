// @vitest-environment jsdom
// The Summary panel's states and the Share menu's actions, in a browser-like page.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SummaryRequest } from "../api.ts";
import { ShareMenu } from "./ShareMenu.tsx";
import { SummaryPanel, summaryKey, type SummaryRun } from "./Summary.tsx";

const about = ["Consideration", "Dec 2025 — Nov 2026", "All demographics"];
const done: SummaryRun = {
  key: "k", about, status: "done",
  reply: { paragraphs: ["Your consideration fell **7 points**, from **27%** to **20%**: a real change.", "You're **6th** of all 11 brands."], source: "template", fallback: "no_model" },
};
let copied: string[] = [];
beforeEach(() => {
  copied = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { copied.push(t); } } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the Summary panel", () => {
  const panel = (run: SummaryRun, stale = false) => {
    const onRerun = vi.fn();
    const onClose = vi.fn();
    render(<SummaryPanel run={run} stale={stale} onRerun={onRerun} onClose={onClose} />);
    return { onRerun, onClose };
  };

  it("shows that it's working, with Copy text off until there's text", () => {
    panel({ key: "k", about, status: "loading" });
    expect(screen.getByText("Summarizing your trends…")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Copy text/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the summary with its key numbers in bold, says how it was written, and copies it as plain text", async () => {
    panel(done);
    expect(screen.getByText("7 points").tagName).toBe("STRONG");
    expect(screen.getByText(/This summary has been created/)).toBeTruthy();
    expect(screen.getByText(/no AI model is set up here/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Copy text/ }));
    await screen.findByRole("button", { name: /Copied/ });
    expect(copied).toEqual([
      "Summary: Consideration | Dec 2025 — Nov 2026 | All demographics\n\nYour consideration fell 7 points, from 27% to 20%: a real change.\n\nYou're 6th of all 11 brands.",
    ]);
  });

  it("says when the view has changed since, and reruns", () => {
    const { onRerun } = panel(done, true);
    expect(screen.getByRole("status").textContent).toMatch(/Out of date: the view has changed since this summary/);
    fireEvent.click(screen.getByRole("button", { name: /Rerun/ }));
    expect(onRerun).toHaveBeenCalledOnce();
  });

  it("explains a failure and offers to try again", () => {
    const { onRerun } = panel({ key: "k", about, status: "error", error: "start_period must be before end_period" });
    expect(screen.getByText(/Couldn't write a summary/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(onRerun).toHaveBeenCalledOnce();
  });

  it("closes on ×, and on Esc unless Esc is closing a menu", () => {
    const { onClose } = panel(done);
    fireEvent.click(screen.getByRole("button", { name: "Close summary" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const menu = document.body.appendChild(Object.assign(document.createElement("div"), { role: "menu" }));
    menu.setAttribute("role", "menu");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    menu.remove();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("treats brands and filters as sets, so toggling one off and on again isn't a change", () => {
    const req: SummaryRequest = {
      view: "metric", metric: "CONSIDERATION", brand_ids: ["tesla", "byd", "kia"], start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo",
      filters: ["Region:Auckland", "Gender:Female"],
    };
    expect(summaryKey({ ...req, brand_ids: ["kia", "tesla", "byd"], filters: ["Gender:Female", "Region:Auckland"] })).toBe(summaryKey(req));
    expect(summaryKey({ ...req, metric: "USAGE" })).not.toBe(summaryKey(req));
  });
});

describe("the Share menu", () => {
  const LINK = "http://localhost/#/funnel/timeline?metric=CONSIDERATION&to=2026-11";
  const menu = (withImage = false) => {
    render(<ShareMenu link={() => LINK} csv={() => [["Brand", "Group"], ["Tesla", "$50,000 - $99,999"]]} image={withImage ? async () => new Blob(["png"], { type: "image/png" }) : undefined} name="funnel-lab-test" />);
    fireEvent.click(screen.getByRole("button", { name: /Share/ }));
  };

  it("offers a link and the data, and a picture only for a chart that has one", () => {
    menu();
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Copy link", "Download CSV"]);
    cleanup();
    menu(true);
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Copy link", "Download CSV", "Download image"]);
  });

  it("copies the link", async () => {
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy link/ }));
    await screen.findByText("Link copied. It opens this exact view.");
    expect(copied).toEqual([LINK]);
  });

  it("shows the link to copy by hand when the browser blocks copying", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("blocked"); } } });
    document.execCommand = () => false;
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy link/ }));
    const field = (await screen.findByRole("textbox", { name: "Link to this view" })) as HTMLInputElement;
    expect(field.value).toBe(LINK);
  });

  it("downloads the data as a CSV file", async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return "blob:test"; });
    URL.revokeObjectURL = vi.fn();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Download CSV/ }));
    expect(saved).toEqual(["funnel-lab-test.csv"]);
    await waitFor(() => expect(blobs).toHaveLength(1));
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(blobs[0]);
    });
    // A UTF-8 byte-order mark first, so spreadsheet apps read "—" and "$" right.
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe('﻿Brand,Group\r\nTesla,"$50,000 - $99,999"');
  });
});
