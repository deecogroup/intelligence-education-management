// POST JSON to a webhook without ever throwing or leaking the URL (it is a secret).
export type Fetch = typeof fetch;

export async function postJson(url: string, body: unknown, fetchImpl: Fetch = fetch, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}
