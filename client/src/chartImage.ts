// "Download image": a PNG of a chart we draw as SVG, with its title, filters and legend, so the
// picture makes sense pasted into a deck on its own.
//
// An SVG drawn as an image can't see the page's stylesheet or fonts, so the copy inlines what the
// Tailwind classes set on its text (fill, size, weight) and embeds Quicksand.
import fontUrl from "@fontsource-variable/quicksand/files/quicksand-latin-wght-normal.woff2?url";

const FONT = '"Quicksand Variable", ui-sans-serif, system-ui, sans-serif';
const INK = "#3b2f5c";
const INK_SOFT = "#6b6185";
const CARD = "#fbf9f5";

let fontFace: Promise<string> | null = null;
/** Quicksand as an @font-face rule with the font inlined (fetched once). Empty if it can't be loaded. */
function embeddedFont(): Promise<string> {
  fontFace ??= fetch(fontUrl)
    .then((r) => r.blob())
    .then((blob) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    }))
    .then((data) => `@font-face{font-family:"Quicksand Variable";font-weight:300 700;src:url(${data}) format("woff2");}`)
    .catch(() => "");
  return fontFace;
}

/** A copy of an on-screen SVG that draws the same on its own, at `width` × `height`. */
export async function standaloneSvg(svg: SVGSVGElement, width: number, height: number): Promise<string> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const from = svg.querySelectorAll("text");
  clone.querySelectorAll("text").forEach((t, i) => {
    const cs = getComputedStyle(from[i]);
    for (const p of ["fill", "font-size", "font-weight"]) t.style.setProperty(p, cs.getPropertyValue(p));
  });
  clone.querySelectorAll("title").forEach((t) => t.remove());
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = `${await embeddedFont()}text{font-family:${FONT};}`;
  clone.insertBefore(style, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
}

export interface ChartPicture {
  title: string;
  /** The "Filtered by" line. */
  subtitle: string;
  /** Under the chart: each line's colour, name and value. */
  legend: { name: string; color: string; value?: string }[];
  /** Small print under the legend (e.g. the rolling average). */
  note?: string;
}

/** The chart as a PNG, at twice its size for sharp text: title, filters, chart, legend and note on the card's cream. */
export async function chartPng(svg: SVGSVGElement, o: ChartPicture): Promise<Blob> {
  const scale = 2;
  const vb = svg.viewBox.baseVal;
  const [cw, ch] = [vb.width || svg.clientWidth, vb.height || svg.clientHeight];
  const pad = 28;
  const width = cw + pad * 2;
  await Promise.all([document.fonts.load(`600 18px ${FONT}`), document.fonts.load(`400 12px ${FONT}`)]).catch(() => undefined);

  // Lay the legend out in rows first, so the canvas is the right height.
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = `500 12px ${FONT}`;
  const items = o.legend.map((l) => ({ ...l, text: l.value ? `${l.value}  ${l.name}` : l.name }));
  const rows: (typeof items)[] = [[]];
  let x = 0;
  for (const it of items) {
    const w = 18 + measure.measureText(it.text).width + 20;
    if (x + w > cw && rows.at(-1)!.length) {
      rows.push([]);
      x = 0;
    }
    rows.at(-1)!.push(it);
    x += w;
  }
  const chartTop = pad + 52;
  const legendTop = chartTop + ch + 16;
  const height = legendTop + rows.length * 22 + (o.note ? 22 : 0) + pad;

  const img = new Image();
  const url = URL.createObjectURL(new Blob([await standaloneSvg(svg, cw, ch)], { type: "image/svg+xml" }));
  try {
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.fillStyle = CARD;
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = INK;
    ctx.font = `600 18px ${FONT}`;
    ctx.fillText(o.title, pad, pad + 16);
    ctx.fillStyle = INK_SOFT;
    ctx.font = `400 11px ${FONT}`;
    ctx.fillText(o.subtitle, pad, pad + 38);
    ctx.drawImage(img, pad, chartTop, cw, ch);
    ctx.font = `500 12px ${FONT}`;
    rows.forEach((row, r) => {
      let lx = pad;
      const y = legendTop + r * 22 + 10;
      for (const it of row) {
        ctx.fillStyle = it.color;
        ctx.beginPath();
        ctx.arc(lx + 6, y - 4, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = INK;
        ctx.fillText(it.text, lx + 18, y);
        lx += 18 + ctx.measureText(it.text).width + 20;
      }
    });
    if (o.note) {
      ctx.fillStyle = INK_SOFT;
      ctx.font = `400 11px ${FONT}`;
      ctx.fillText(o.note, pad, legendTop + rows.length * 22 + 12);
    }
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Saves a file the browser's usual way. */
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Copies text, with a fallback for browsers that block the clipboard API. True when it worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
