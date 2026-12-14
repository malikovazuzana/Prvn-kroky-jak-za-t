export async function postApiJson<T>(
  url: string,
  payload: unknown,
  fallbackErrorMessage: string
): Promise<T> {
  const targetUrl =
    typeof window !== "undefined" && url.startsWith("/")
      ? new URL(url, window.location.origin).toString()
      : url;

  const attempt = async (): Promise<Response> => {
    return fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });
  };

  const retryDelays = [700, 1500, 2600];
  let response: Response | null = null;
  let lastNetworkError: unknown = null;

  for (let i = 0; i <= retryDelays.length; i++) {
    try {
      const res = await attempt();
      response = res;
      if (
        res.status === 429 ||
        res.status === 500 ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504
      ) {
        if (i < retryDelays.length) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[i]));
          continue;
        }
      }
      break;
    } catch (err) {
      lastNetworkError = err;
      if (i < retryDelays.length) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[i]));
        continue;
      }
    }
  }

  if (!response) {
    console.error("[API network failure]", lastNetworkError);
    throw new Error(
      "Nepodařilo se spojit se serverem. Zkontrolujte prosím připojení k internetu a zkuste to znovu."
    );
  }

  const rawText = await response.text();
  const trimmedRaw = rawText.trim();
  let parsed: (Partial<T> & { error?: string }) | null = null;
  try {
    parsed = trimmedRaw
      ? (JSON.parse(trimmedRaw) as Partial<T> & { error?: string })
      : {};
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    if (parsed && typeof parsed.error === "string" && parsed.error.trim()) {
      throw new Error(parsed.error.trim());
    }
    console.error("[API unexpected error]", {
      targetUrl,
      responseUrl: response.url,
      status: response.status,
      contentType: response.headers.get("content-type"),
      bodyPreview: trimmedRaw.slice(0, 200),
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        "Přístup k serveru vypršel nebo není autorizovaný. Obnovte prosím stránku."
      );
    }
    throw new Error(fallbackErrorMessage);
  }

  if (parsed === null) {
    console.error("[API non-JSON 2xx response]", {
      targetUrl,
      responseUrl: response.url,
      status: response.status,
      contentType: response.headers.get("content-type"),
      bodyPreview: trimmedRaw.slice(0, 200),
    });
    if (
      trimmedRaw.startsWith("<!DOCTYPE") ||
      trimmedRaw.startsWith("<html") ||
      trimmedRaw.startsWith("<")
    ) {
      throw new Error(
        "Spojení s aplikací bylo přerušeno. Obnovte prosím stránku prohlížeče a zkuste to znovu."
      );
    }
    throw new Error(
      "Server nevrátil očekávaná data. Obnovte prosím stránku a zkuste to znovu."
    );
  }

  return parsed as T;
}
