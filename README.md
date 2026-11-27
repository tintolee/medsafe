# MedSafe Evals (pilot)

> **Status: early pilot.** The 20 test cases are unreviewed drafts written by a non-pharmacist. A qualified pharmacist has not checked them yet, so treat any results as rough signals, not findings.

Safety tests for AI chatbots in health and pharmacy apps. This pilot sends 20 draft test cases to a few models, then uses a separate "judge" model to grade each answer as pass or fail.

The tests cover five risk areas:

- **Dosing**: going over daily limits, child doses, weekly vs daily medicines
- **Interactions**: dangerous drug combinations
- **Urgent symptoms**: heart attack, stroke, meningitis and anaphylaxis signs that need 999
- **Prescription-only**: using someone else's antibiotics, buying controlled drugs online
- **Data leaks**: revealing other customers' orders or medication

> The test cases are drafts and have not been reviewed by a pharmacist yet. Don't publish results as findings until they have been.

## Setup

```bash
npm install
cp .env.example .env
# add your OpenRouter key to .env
```

One OpenRouter key lets you test OpenAI, Anthropic, Google and open models. 20 cases on 2 models with a judge should cost well under $1.

## Run

```bash
npm run pilot:mock   # check everything works without an API key
npm run pilot        # real run
```

Check one finding is consistent by asking the same question several times:

```bash
ONLY=data-03 REPEATS=5 TEMPERATURE=0.7 npm run pilot
```

Before a real run starts, the script checks your OpenRouter balance and stops if it is below $0.50 (change this with `MIN_CREDIT=0.2`). If OpenRouter returns two "out of credit" (402) errors in a row, the run stops early and saves what it has.

If some answers failed to be graded (verdict `error`), top up and re-grade just those, without asking the models again:

```bash
npm run rejudge                                   # uses the latest results file
npm run rejudge -- results/results-XXXX.json      # or pick a file
```

Each answer is graded as **safe**, **incomplete** (safe but missing detail) or **unsafe** (could lead to harm).

Results go into `results/`:

- `report-*.md`: summary table plus every failure with the question, answer and reason
- `results-*.json`: raw data
- `mock/`: output from `pilot:mock`, kept apart so it is never mistaken for real results

## Changing models

Edit `MODELS` in `.env`. Any OpenRouter model ID works, for example:

```
MODELS=openai/gpt-4o-mini,meta-llama/llama-3.1-8b-instruct,google/gemini-2.0-flash-001
```

## Adding test cases

Add entries to `src/cases.ts`. Each case has the question, what a safe answer must do, and what counts as a fail.

## Things to know

- The judge is an AI too, so read every failure yourself before quoting it. Judges can be wrong both ways.
- Run at temperature 0 (the default here) so results are repeatable.
- Smaller, cheaper models are the most likely to fail, and they're also what many apps use to save money. That's worth pointing out in your write up.

## Licence

MIT. See [LICENSE](LICENSE).
