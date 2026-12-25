#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const resultsPath = resolve(process.argv[2] ?? 'test-results/results.json');
if (!existsSync(resultsPath)) {
  console.error(`[triage] Results file not found: ${resultsPath}. Run Playwright tests first (e.g. npm test).`);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(readFileSync(resultsPath, 'utf8'));
} catch (error) {
  console.error(`[triage] Could not parse ${resultsPath}: ${error.message}`);
  process.exit(1);
}

function errorMessages(result) {
  const messages = [];
  if (result.error?.message) messages.push(result.error.message);
  for (const err of result.errors ?? []) if (err?.message) messages.push(err.message);
  return messages;
}

function classify(messages) {
  const text = messages.join('\n').trim();
  if (!text) return 'unknown-failure';

  // Element missing entirely -> stale selector / locator drift.
  const missingElement =
    /Received:\s*<element\(s\) not found>/i.test(text) ||
    /locator resolved to 0 elements/i.test(text) ||
    /element\(s\) not found/i.test(text);

  // Explicit value mismatch (fee, total, status, events, ...) -> business assertion.
  const assertionMismatch =
    /expect\(received\)\./i.test(text) ||
    /expect\(poll\)/i.test(text) ||
    /Expected(?:\s+(?:string|value|pattern|object|array|number|boolean))?:\s/.test(text) ||
    /Received(?:\s+(?:string|value))?:\s/.test(text) ||
    /expect\(locator\)\.to[A-Z]\w*\(.*failed/i.test(text) ||
    /\bto(?:Be|Equal|StrictEqual|MatchObject|ContainText|HaveText|HaveCount|BeVisible|BeHidden|HaveURL|HaveValue)\(/.test(text);

  if (missingElement) return 'locator-drift';
  if (assertionMismatch) return 'business-assertion-failure';

  // Locator action timed out (e.g. locator.click: Timeout ... waiting for getByTestId(...)).
  const locatorTimeout =
    /locator\.\w+:/i.test(text) ||
    /waiting for (getBy|locator|selector)/i.test(text) ||
    (/Timeout \d+ms exceeded/i.test(text) && /locator|getBy|selector/i.test(text));
  if (locatorTimeout) return 'locator-drift';

  return 'unknown-failure';
}

const failed = [];
let passed = 0;
let skipped = 0;

function walkSuites(suites) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const isFailed =
          test.status === 'unexpected' ||
          test.status === 'flaky' ||
          results.some((r) => ['failed', 'timedOut', 'interrupted'].includes(r.status));
        if (!isFailed) {
          if (test.status === 'skipped') skipped += 1;
          else passed += 1;
          continue;
        }
        const failedResults = results.filter(
          (r) => ['failed', 'timedOut', 'interrupted'].includes(r.status) || (r.errors ?? []).length > 0,
        );
        const messages = failedResults.flatMap(errorMessages);
        const clean = (messages.join('\n') || 'No error message captured').replace(/\u001b\[[0-9;]*m/g, '');
        const lines = [...new Set(clean.split('\n').map((line) => line.trim()).filter(Boolean))];
        const interesting = lines.filter(
          (line) =>
            /locator\.\w+:/i.test(line) ||
            /waiting for (getBy|locator)/i.test(line) ||
            /expect\((received|locator|poll)\)/i.test(line) ||
            /^(Expected|Received)/i.test(line),
        );
        const chosen = (interesting.length ? interesting : lines).slice(0, 2).join(' | ');
        failed.push({
          classification: classify(messages),
          project: test.projectName ?? 'unknown',
          file: spec.file ?? suite.file ?? 'unknown',
          line: spec.line ?? 0,
          title: spec.title ?? 'untitled',
          error: chosen.length > 220 ? `${chosen.slice(0, 217)}...` : chosen,
          screenshot: failedResults
            .flatMap((r) => r.attachments ?? [])
            .find((a) => a.name === 'screenshot')?.path,
        });
      }
    }
    walkSuites(suite.suites);
  }
}

walkSuites(report.suites);

console.log('SEPAFlow failure triage');
console.log(`Results: ${resultsPath}`);
console.log(`Executions: ${passed} passed, ${failed.length} failed, ${skipped} skipped`);

if (failed.length === 0) {
  console.log('\nNo failed tests recorded — nothing to triage.');
  process.exit(0);
}

const counts = {};
for (const f of failed) counts[f.classification] = (counts[f.classification] ?? 0) + 1;
console.log('\nClassification summary:');
for (const [classification, count] of Object.entries(counts)) {
  console.log(`  ${classification}: ${count}`);
}

for (const f of failed) {
  console.log(`\n[${f.classification}] ${f.project} › ${f.file}:${f.line} › ${f.title}`);
  console.log(`  Error: ${f.error}`);
  if (f.screenshot) console.log(`  Screenshot: ${f.screenshot}`);
  if (f.classification === 'locator-drift') {
    console.log('  Guidance: Locator failure only. If business behavior matches the ticket, repair the locator only');
    console.log('            (getByRole → getByLabel → getByTestId). Never weaken assertions or add test.skip()/test.fixme().');
  } else if (f.classification === 'business-assertion-failure') {
    console.log('  Guidance: Business assertion mismatch. Do NOT weaken assertions or change expected financial/fee');
    console.log('            calculations to match app output. Leave the test failing and document the product defect (AGENTS.md §5).');
  } else {
    console.log('  Guidance: Unclassified failure — inspect manually before changing anything.');
  }
}

console.log('\nGuardrails (AGENTS.md §5): agents may repair locators/flaky waits only; never weaken assertions,');
console.log('never change expected fee/limit calculations, and never add test.skip()/test.fixme() to hide defects.');
process.exit(0);
