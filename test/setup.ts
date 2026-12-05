/**
 * Runs before every test file. Guards the sandbox: no test may reach Wyze's
 * cloud, so global fetch throws for any Wyze host (wyze.com, wyzecam.com and
 * their subdomains, such as auth-prod.api.wyze.com and api.wyzecam.com)
 * before a request is sent. Local requests (the fake Wyze server on
 * 127.0.0.1) pass through. See docs/testing.md.
 */

// Warm ICU before any test starts. The first collator, time-zone date format
// and number format in a process load ICU data, which on CI runners has taken
// seconds and landed in whichever test first formats a number or a date.
// Setup files run outside test timeouts (as Mesh UI).
"a".localeCompare("b");
new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(0);
(1234.5).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const WYZE_HOST = /(^|\.)(wyze|wyzecam)\.com\.?$/i;

export const BLOCKED_MESSAGE = "Blocked: tests must never call Wyze's real API. Use the demo backend or the fake Wyze server.";

function hostOf(input: RequestInfo | URL): string | null {
  try {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new URL(href).hostname;
  } catch {
    return null;
  }
}

export function isWyzeHost(input: RequestInfo | URL): boolean {
  const host = hostOf(input);
  return host !== null && WYZE_HOST.test(host);
}

const realFetch = globalThis.fetch;

globalThis.fetch = async function guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (isWyzeHost(input)) throw new Error(BLOCKED_MESSAGE);
  return realFetch(input, init);
};
