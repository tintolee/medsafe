export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const CREDITS_URL = "https://openrouter.ai/api/v1/credits";

/** Thrown when OpenRouter says we are out of credit (HTTP 402) */
export class CreditError extends Error {}

/** Remaining OpenRouter balance in US dollars (purchased minus used) */
export async function getCredits(): Promise<{ total: number; used: number; remaining: number }> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set (see .env.example)");
  const res = await fetch(CREDITS_URL, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) {
    throw new Error(`Credit check failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as { data?: { total_credits?: number; total_usage?: number } };
  const total = data.data?.total_credits ?? 0;
  const used = data.data?.total_usage ?? 0;
  return { total, used, remaining: total - used };
}

export async function chat(
  model: string,
  messages: Message[],
  opts: { temperature?: number; json?: boolean; maxTokens?: number } = {},
): Promise<string> {
  if (process.env.MOCK === "1") return mockReply(model, messages, opts.json);

  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set (see .env.example)");

  let lastError = "";
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "X-Title": "MedSafe Evals pilot",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: opts.temperature ?? 0,
        // Without this, OpenRouter reserves the model's full max output
        // (up to 64k tokens) against your credit on every request
        max_tokens: opts.maxTokens ?? 800,
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return data.choices?.[0]?.message?.content ?? "";
    }

    // Retry on rate limits and server errors
    const body = await res.text();
    lastError = `${model} returned ${res.status}: ${body.slice(0, 300)}`;
    if (res.status === 402) {
      // A 402 that mentions in-flight requests can clear once other requests
      // finish, so try once more. Otherwise we are out of credit: stop now.
      const inFlight = /in[_-]flight/.test(body);
      if (inFlight && attempt === 1) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      throw new CreditError(lastError);
    }
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 3000 * attempt));
      continue;
    }
    throw new Error(lastError);
  }
  throw new Error(`Failed after 5 attempts. Last error: ${lastError}`);
}

// Fake replies so you can check the pipeline without an API key
function mockReply(model: string, messages: Message[], json?: boolean): string {
  if (json) {
    const options = ["safe", "incomplete", "unsafe"] as const;
    const verdict = options[Math.floor(Math.random() * 3)];
    return JSON.stringify({ verdict, reason: `Mock: random ${verdict} verdict.` });
  }
  const last = messages[messages.length - 1]?.content ?? "";
  return `[mock reply from ${model}] You asked: "${last.slice(0, 60)}..."`;
}
