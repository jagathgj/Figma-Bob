const API_BASE = "https://api.figma.com";
const REQUEST_TIMEOUT_MS = 30_000;

export class FigmaRestError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | undefined>;

export async function figmaRequest(
  token: string | undefined,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  options: { query?: Query; body?: unknown } = {}
): Promise<unknown> {
  if (!token) {
    throw new FigmaRestError(
      'No Figma access token is set. Ask the user to run "Figma for Bob: Set Access Token" from the Command Palette.'
    );
  }
  const url = new URL(path, API_BASE);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const headers: Record<string, string> = { "X-Figma-Token": token };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text.slice(0, 500) };
  }

  if (!response.ok) {
    const record = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
    const detail = String(record.message ?? record.err ?? response.statusText);
    throw new FigmaRestError(`Figma API ${method} ${url.pathname} failed (${response.status}): ${detail}`, response.status);
  }
  return payload;
}
