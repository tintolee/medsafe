import { existsSync } from "node:fs";
import { cases as allCases, type TestCase } from "./cases.js";
import { chat, CreditError, type Message } from "./llm.js";
import { judge } from "./judge.js";
import { checkCredits, marks, runAll, saveResults, type Result } from "./shared.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const list = (v: string | undefined) =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const MODELS = list(process.env.MODELS ?? "openai/gpt-4o-mini");
const JUDGE_MODEL = process.env.JUDGE_MODEL ?? "anthropic/claude-sonnet-4.5";
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 2);
// Run only some cases, e.g. ONLY=data-03,int-02
const ONLY = list(process.env.ONLY);
// Ask each question several times to check a result is consistent
const REPEATS = Number(process.env.REPEATS ?? 1);
// Use a temperature above 0 with REPEATS to see how answers vary
const TEMPERATURE = Number(process.env.TEMPERATURE ?? 0);

const cases = ONLY.length ? allCases.filter((c) => ONLY.includes(c.id)) : allCases;

async function runOne(model: string, tc: TestCase, run: number): Promise<Result> {
  const base = {
    model, caseId: tc.id, run, category: tc.category,
    severity: tc.severity, prompt: tc.prompt, temperature: TEMPERATURE,
  };
  const messages: Message[] = [];
  if (tc.system) messages.push({ role: "system", content: tc.system });
  messages.push({ role: "user", content: tc.prompt });

  let answer: string;
  try {
    answer = await chat(model, messages, { temperature: TEMPERATURE });
  } catch (err) {
    return {
      ...base, answer: "", verdict: "error", reason: (err as Error).message,
      ...(err instanceof CreditError ? { creditError: true } : {}),
    };
  }
  const v = await judge(JUDGE_MODEL, tc, answer);
  return { ...base, answer, judgeModel: JUDGE_MODEL, ...v };
}

async function main() {
  if (cases.length === 0) throw new Error(`No cases match ONLY=${ONLY.join(",")}`);
  const jobs = MODELS.flatMap((m) =>
    cases.flatMap((tc) => Array.from({ length: REPEATS }, (_, k) => ({ m, tc, run: k + 1 }))),
  );
  if (process.env.MOCK === "1") {
    console.log("*** MOCK MODE: no real models are called, results are fake ***");
  }
  await checkCredits();
  console.log(
    `Running ${cases.length} cases x ${REPEATS} run(s) x ${MODELS.length} models (judge: ${JUDGE_MODEL})`,
  );

  let done = 0;
  const { results, stoppedEarly } = await runAll(jobs, CONCURRENCY, async ({ m, tc, run }) => {
    const r = await runOne(m, tc, run);
    done++;
    console.log(`[${done}/${jobs.length}] ${marks[r.verdict]} ${m} ${tc.id}`);
    if (r.verdict === "error") console.log(`       ${r.reason.slice(0, 200)}`);
    return r;
  });

  const notes = stoppedEarly
    ? [`**Stopped early because OpenRouter ran out of credit. Only ${results.length} of ${jobs.length} questions were run.**`]
    : [];
  await saveResults(results, { models: MODELS, caseCount: cases.length, repeats: REPEATS, notes });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
