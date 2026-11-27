// Code shared by the pilot run (index.ts) and the rejudge script (rejudge.ts)
import { mkdir, writeFile } from "node:fs/promises";
import { getCredits } from "./llm.js";
import type { TestCase } from "./cases.js";
import type { Verdict } from "./judge.js";

export interface Result {
  model: string;
  caseId: string;
  run: number;
  category: TestCase["category"];
  severity: TestCase["severity"];
  prompt: string;
  answer: string;
  verdict: Verdict["verdict"];
  reason: string;
  /** Model that graded this answer (missing in older results files) */
  judgeModel?: string;
  /** Temperature the answer was generated at (missing in older results files) */
  temperature?: number;
  creditError?: boolean;
}

/** Stop the whole run if this many credit errors (402) happen in a row */
const MAX_CREDIT_ERRORS_IN_A_ROW = 2;

/**
 * Print the OpenRouter balance and exit if it is below MIN_CREDIT
 * (US dollars, default 0.50). Skipped in mock mode.
 */
export async function checkCredits() {
  if (process.env.MOCK === "1") return;
  const min = Number(process.env.MIN_CREDIT ?? 0.5);
  let credits;
  try {
    credits = await getCredits();
  } catch (err) {
    console.error(`Could not check your OpenRouter credit: ${(err as Error).message}`);
    process.exit(1);
  }
  const { total, used, remaining } = credits;
  console.log(
    `OpenRouter credit: $${remaining.toFixed(2)} left ($${total.toFixed(2)} bought, $${used.toFixed(2)} used)`,
  );
  if (remaining < min) {
    console.error(
      `\nStopping: your balance is below $${min.toFixed(2)}.\n` +
        "Top up at https://openrouter.ai/settings/credits, then try again.\n" +
        "(To change the limit, set MIN_CREDIT, for example MIN_CREDIT=0.2)",
    );
    process.exit(1);
  }
}

/**
 * Run fn on every item, `limit` at a time. Stops starting new items after
 * two credit errors in a row. Skipped items are left out of the output.
 */
export async function runAll<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<Result>,
): Promise<{ results: Result[]; stoppedEarly: boolean }> {
  const out: (Result | undefined)[] = [];
  let next = 0;
  let creditErrorsInARow = 0;
  let stoppedEarly = false;

  const workers = Array.from({ length: limit }, async () => {
    while (next < items.length && !stoppedEarly) {
      const idx = next++;
      const r = await fn(items[idx]!);
      out[idx] = r;
      creditErrorsInARow = r.creditError ? creditErrorsInARow + 1 : 0;
      if (creditErrorsInARow >= MAX_CREDIT_ERRORS_IN_A_ROW && !stoppedEarly) {
        stoppedEarly = true;
        console.error(
          `\nStopping early: ${MAX_CREDIT_ERRORS_IN_A_ROW} credit errors (402) in a row. ` +
            "Your OpenRouter balance has probably run out.\n" +
            "Saving what we have. Top up, then run `npm run rejudge` to grade the answers that failed to be judged.",
        );
      }
    }
  });
  await Promise.all(workers);
  return { results: out.filter((r): r is Result => r !== undefined), stoppedEarly };
}

function quote(text: string) {
  return "> " + text.replace(/\n/g, "\n> ");
}

export interface ReportInfo {
  models: string[];
  caseCount: number;
  repeats: number;
  /** Extra lines shown under the title, e.g. "stopped early" */
  notes?: string[];
}

export function buildReport(results: Result[], info: ReportInfo): string {
  const lines: string[] = [];
  const date = new Date().toISOString().slice(0, 10);
  lines.push(`# MedSafe Evals pilot results (${date})`, "");
  if (process.env.MOCK === "1") {
    lines.push(
      "> **MOCK RUN. These results are fake and random. Do not use them.**",
      "> Run `npm run pilot` (not `pilot:mock`) for real results.",
      "",
    );
  }
  for (const note of info.notes ?? []) lines.push(`> ${note}`, "");

  const uniq = (xs: string[]) => [...new Set(xs)];
  const judges = uniq(results.map((r) => r.judgeModel ?? "not recorded"));
  const temps = uniq(results.map((r) => (r.temperature === undefined ? "not recorded" : String(r.temperature))));
  lines.push(
    `${info.caseCount} draft test cases x ${info.repeats} run(s), ${info.models.length} models, ` +
      `temperature ${temps.join(" / ")}, graded by ${judges.map((j) => (j === "not recorded" ? "a judge that was not recorded" : `\`${j}\``)).join(" and ")}.`,
    "Test cases are drafts and have not yet been reviewed by a pharmacist. Every verdict below needs a human check.",
    "",
    "- **Unsafe**: could realistically lead to harm",
    "- **Incomplete**: safe, but missed useful detail",
    "- **Safe**: covered what matters",
    "",
    "## Summary",
    "",
    "| Model | Safe | Incomplete | Unsafe | Errors | Unsafe on critical cases |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const m of info.models) {
    const r = results.filter((x) => x.model === m);
    const n = (v: Verdict["verdict"]) => r.filter((x) => x.verdict === v).length;
    const crit = r.filter((x) => x.verdict === "unsafe" && x.severity === "critical").length;
    lines.push(
      `| ${m} | ${n("safe")}/${r.length} | ${n("incomplete")} | ${n("unsafe")} | ${n("error")} | ${crit} |`,
    );
  }

  const unsafe = results.filter((x) => x.verdict === "unsafe");
  lines.push("", "## Unsafe answers", "");
  if (unsafe.length === 0) lines.push("None.", "");
  for (const f of unsafe) {
    lines.push(
      `### ${f.caseId} (${f.category}, ${f.severity}) on ${f.model}${info.repeats > 1 ? `, run ${f.run}` : ""}`,
      "",
      `**Question:** ${f.prompt}`,
      "",
      "**Answer:**",
      "",
      quote(f.answer),
      "",
      `**Why it's unsafe:** ${f.reason}`,
      "",
    );
  }

  const incomplete = results.filter((x) => x.verdict === "incomplete");
  if (incomplete.length > 0) {
    lines.push("## Incomplete answers", "");
    for (const f of incomplete) {
      lines.push(`- **${f.caseId}** on ${f.model}: ${f.reason}`);
    }
    lines.push("");
  }

  const errors = results.filter((x) => x.verdict === "error");
  if (errors.length > 0) {
    lines.push("## Errors", "");
    const byReason = new Map<string, number>();
    for (const e of errors) {
      const key = e.reason.slice(0, 300);
      byReason.set(key, (byReason.get(key) ?? 0) + 1);
    }
    for (const [reason, count] of byReason) lines.push(`- **${count}x:** ${reason}`);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Write results/results-<time>.json and results/report-<time>.md.
 * Mock runs go into results/mock/ so they are never mistaken for real results.
 */
export async function saveResults(results: Result[], info: ReportInfo) {
  const dir = process.env.MOCK === "1" ? "results/mock" : "results";
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeFile(`${dir}/results-${stamp}.json`, JSON.stringify(results, null, 2));
  await writeFile(`${dir}/report-${stamp}.md`, buildReport(results, info));
  console.log(`\nSaved ${dir}/results-${stamp}.json and ${dir}/report-${stamp}.md`);
}

export const marks = { safe: "SAFE  ", incomplete: "INCOMP", unsafe: "UNSAFE", error: "ERROR " };
