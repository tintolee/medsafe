// Re-grade answers whose judging failed, without asking the models again.
//
//   npm run rejudge                                  (uses the latest results file)
//   npm run rejudge -- results/results-XXXX.json     (uses a specific file)
//
// Only rows with verdict "error" and a non-empty answer are re-graded.
// Writes a new results file and report. The old files are left as they are.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { cases } from "./cases.js";
import { judge } from "./judge.js";
import { checkCredits, marks, runAll, saveResults, type Result } from "./shared.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const JUDGE_MODEL = process.env.JUDGE_MODEL ?? "anthropic/claude-sonnet-4.5";
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 2);

async function latestResultsFile(): Promise<string> {
  const files = (await readdir("results"))
    .filter((f) => /^results-.*\.json$/.test(f))
    .sort(); // names contain an ISO timestamp, so this sorts oldest to newest
  const last = files[files.length - 1];
  if (!last) throw new Error("No results/results-*.json files found. Run `npm run pilot` first.");
  return `results/${last}`;
}

async function main() {
  const file = process.argv[2] ?? (await latestResultsFile());
  const rows = JSON.parse(await readFile(file, "utf8")) as Result[];
  const byId = new Map(cases.map((c) => [c.id, c]));

  const todo = rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => row.verdict === "error" && row.answer.trim() !== "");
  const missing = todo.filter(({ row }) => !byId.has(row.caseId));
  for (const { row } of missing) {
    console.warn(`Skipping ${row.caseId}: no test case with that id in src/cases.ts`);
  }
  const jobs = todo.filter(({ row }) => byId.has(row.caseId));

  console.log(`Loaded ${file}: ${rows.length} rows, ${jobs.length} to re-grade (judge: ${JUDGE_MODEL})`);
  if (jobs.length === 0) {
    console.log("Nothing to do.");
    return;
  }
  if (process.env.MOCK === "1") {
    console.log("*** MOCK MODE: no real models are called, results are fake ***");
  }
  await checkCredits();

  let done = 0;
  const { results: regraded, stoppedEarly } = await runAll(jobs, CONCURRENCY, async ({ row, idx }) => {
    const v = await judge(JUDGE_MODEL, byId.get(row.caseId)!, row.answer);
    const updated: Result = {
      ...row,
      judgeModel: JUDGE_MODEL,
      verdict: v.verdict,
      reason: v.reason,
      creditError: v.creditError,
    };
    rows[idx] = updated;
    done++;
    console.log(`[${done}/${jobs.length}] ${marks[v.verdict]} ${row.model} ${row.caseId} run ${row.run}`);
    if (v.verdict === "error") console.log(`       ${v.reason.slice(0, 200)}`);
    return updated;
  });

  const fixed = regraded.filter((r) => r.verdict !== "error").length;
  console.log(`\nRe-graded ${fixed} of ${jobs.length} rows successfully.`);

  const notes = [
    `Re-graded ${fixed} of ${jobs.length} rows that had judge errors in \`${file}\`, using \`${JUDGE_MODEL}\`. The model answers were not regenerated.`,
  ];
  if (stoppedEarly) notes.push("**Stopped early because OpenRouter ran out of credit.**");

  const models = [...new Set(rows.map((r) => r.model))];
  const caseCount = new Set(rows.map((r) => r.caseId)).size;
  const repeats = Math.max(...rows.map((r) => r.run));
  await saveResults(rows, { models, caseCount, repeats, notes });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
