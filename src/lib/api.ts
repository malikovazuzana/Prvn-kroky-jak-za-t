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

  let response: Response;
  try {
    response = await attempt();
    if (
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504
    ) {
      await new Promise((resolve) => setTimeout(resolve, 650));
      response = await attempt();
    }
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 650));
    try {
      response = await attempt();
    } catch {
      throw new Error(
        "Nepodařilo se spojit se serverem. Zkontrolujte prosím připojení k internetu nebo obnovte stránku."
      );
    }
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
    throw new Error(`${fallbackErrorMessage} (HTTP ${response.status})`);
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
        "Spojení s aplikací bylo přerušeno (server vrátil stránku místo dat). Obnovte prosím stránku prohlížeče a zkuste to znovu."
      );
    }
    throw new Error(
      "Server nevrátil očekávaná data. Obnovte prosím stránku a zkuste to znovu."
    );
  }

  return parsed as T;
}
