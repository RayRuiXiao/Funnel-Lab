import { useEffect, useState } from "react";
import type { AskCall } from "../../lib/domain.ts";

// Failed requests are reported app-wide (App shows one banner with Retry) instead of each page
// silently rendering empty charts. Retry re-runs every hook on the page.
export const API_ERROR = "funnel-lab:api-error";
export const API_OK = "funnel-lab:api-ok";
export const RETRY = "funnel-lab:retry";
/** Opens Ask AI and sends a question, with the exact tool call it needs when the app knows it. */
export const ASK = "funnel-lab:ask";
export interface AskDetail { question: string; call?: AskCall }
export const askAi = (question: string, call?: AskCall) => window.dispatchEvent(new CustomEvent<AskDetail>(ASK, { detail: { question, call } }));

/** Minimal data hook: re-runs when deps change or on Retry, ignores stale responses. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const retry = () => setAttempt((a) => a + 1);
    window.addEventListener(RETRY, retry);
    return () => window.removeEventListener(RETRY, retry);
  }, []);

  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => {
        if (!live) return;
        setState({ data, loading: false });
        window.dispatchEvent(new Event(API_OK));
      },
      (error: Error) => {
        if (!live) return;
        setState((s) => ({ data: s.data, error, loading: false }));
        window.dispatchEvent(new CustomEvent(API_ERROR, { detail: error.message }));
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);
  return state;
}
