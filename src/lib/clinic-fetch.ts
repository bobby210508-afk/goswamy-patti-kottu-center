async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: "The server returned an invalid response." };
  }
}

export async function fetchClinicAvailability(date: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    let response: Response;
    let result: Record<string, unknown>;

    try {
      response = await fetch(`/api/clinic?date=${encodeURIComponent(date)}`, {
        cache: "no-store",
        signal: controller.signal
      });
      result = await readJson(response);
    } catch {
      if (attempt === 2) {
        throw new Error("Clinic availability could not be loaded. Check your connection and try again.");
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
      continue;
    } finally {
      window.clearTimeout(timeout);
    }

    if (!response.ok) {
      const message =
        typeof result.error === "string"
          ? result.error
          : "Clinic availability is temporarily unavailable.";
      if (response.status < 500 || attempt === 2) throw new Error(message);
      await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
      continue;
    }

    return result;
  }

  throw new Error("Clinic availability could not be loaded. Check your connection and try again.");
}
