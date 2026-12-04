import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import { inline } from "./Markdown.tsx";

describe("links in answers", () => {
  it("turns https markdown links into safe new-tab links", () => {
    const parts = inline("See [The Post](https://example.com/a) for more.");
    const a = parts.find((p) => isValidElement(p) && p.type === "a") as any;
    expect(a.props).toMatchObject({ href: "https://example.com/a", target: "_blank", rel: "noopener noreferrer nofollow", children: "The Post" });
  });
  it("leaves anything that isn't http(s) as plain text", () => {
    const parts = inline("[click](javascript:alert(1))");
    expect(parts.some((p) => isValidElement(p) && p.type === "a")).toBe(false);
  });
});
