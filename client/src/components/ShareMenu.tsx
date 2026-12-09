// The "Share" pill, as in Tracksuit: the filled purple action above a chart. Any page can use it:
// give it the link that reopens the view (see share.ts), the chart's rows for a CSV, and, for a
// chart drawn as SVG, a way to make its picture.
import { Check, FileSpreadsheet, ImageDown, Link2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { copyText, download } from "../chartImage.ts";
import { toCsv, type CsvRow } from "../share.ts";
import { MenuItem, MenuNote, PillMenu } from "./Menu.tsx";

export function ShareMenu({ link, csv, image, name }: {
  /** The URL that reopens exactly this view. */
  link: () => string;
  /** The chart's data, header row first. */
  csv?: () => CsvRow[];
  /** The chart as a PNG. */
  image?: () => Promise<Blob>;
  /** File name, without the extension. */
  name: string;
}) {
  // What the last action did, shown in the menu (a success for a few seconds). If the browser blocks
  // copying, the link is shown to copy by hand.
  const [note, setNote] = useState<{ text: string; ok: boolean; url?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!note?.ok) return;
    const t = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(t);
  }, [note]);
  const copied = note?.ok === true;

  const copyLink = async () => {
    const url = link();
    setNote((await copyText(url)) ? { text: "Link copied. It opens this exact view.", ok: true } : { text: "The browser blocked copying. Copy the link here:", ok: false, url });
  };
  const saveImage = async (close: () => void) => {
    setBusy(true);
    try {
      download(await image!(), `${name}.png`);
      close();
    } catch {
      setNote({ text: "Couldn't make the image. Try again.", ok: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PillMenu icon={Share2} label="Share" tone="filled" width="w-64">
      {(close) => (
        <>
          <MenuItem onClick={copyLink}>
            {copied ? <Check className="size-4 text-mint-600" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
            {copied ? "Link copied" : "Copy link"}
          </MenuItem>
          {csv && (
            <MenuItem onClick={() => { download(new Blob(["﻿" + toCsv(csv())], { type: "text/csv;charset=utf-8" }), `${name}.csv`); close(); }}>
              <FileSpreadsheet className="size-4" aria-hidden />
              Download CSV
            </MenuItem>
          )}
          {image && (
            <MenuItem disabled={busy} onClick={() => saveImage(close)}>
              <ImageDown className="size-4" aria-hidden />
              {busy ? "Making the image…" : "Download image"}
            </MenuItem>
          )}
          {note && (
            <div role="status" className="pt-1">
              <MenuNote>
                {note.ok ? note.text : <span className="text-red-ok">{note.text}</span>}
                {note.url && (
                  <input
                    readOnly
                    value={note.url}
                    aria-label="Link to this view"
                    onFocus={(e) => e.currentTarget.select()}
                    className="mt-1.5 block w-full rounded-md border border-[#e4dfec] bg-white px-2 py-1 text-[11px] text-ink"
                  />
                )}
              </MenuNote>
            </div>
          )}
        </>
      )}
    </PillMenu>
  );
}
