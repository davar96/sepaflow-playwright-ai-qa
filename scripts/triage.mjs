#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const resultsArg = process.argv[2] ?? 'test-results/results.json';
const resultsPath = resolve(resultsArg);
const reportPath = resolve(process.env.TRIAGE_REPORT_PATH ?? 'artifacts/triage-report.md');

function writeMarkdown(markdown) {
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${markdown.trimEnd()}\n`, 'utf8');
}

function mdCell(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, "'")
    .trim();
}

function unavailable(errorMessage) {
  console.error(`[triage] ${errorMessage}`);
  writeMarkdown(`# SEPAFlow Failure Triage

- **Result:** triage results unavailable
- **Details:** ${mdCell(errorMessage)}

Triage could not read the Playwright JSON report. Inspect the workflow logs and uploaded test artifacts directly.
`);
  process.exit(1);
}

if (!existsSync(resultsPath)) {
  unavailable(`Results file not found: ${resultsArg}. Run Playwright tests first (e.g. npx playwright test).`);
}

let report;
try {
  report = JSON.parse(readFileSync(resultsPath, 'utf8'));
} catch (error) {
  unavailable(`Could not parse ${resultsArg}: ${error.message}`);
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
failed.sort(
  (a, b) =>
    a.project.localeCompare(b.project) ||
    a.file.localeCompare(b.file) ||
    a.line - b.line ||
    a.title.localeCompare(b.title),
);

const counts = {};
for (const f of failed) counts[f.classification] = (counts[f.classification] ?? 0) + 1;
const sortedCounts = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));

const guidance = {
  'locator-drift':
    'Locator failure only. If business behavior matches the ticket, repair the locator only (getByRole → getByLabel → getByTestId). Never weaken assertions or add test.skip()/test.fixme().',
  'business-assertion-failure':
    'Business assertion mismatch. Do NOT weaken assertions or change expected financial/fee calculations to match app output. Leave the test failing and document the product defect (AGENTS.md §5).',
  'unknown-failure': 'Unclassified failure — inspect manually before changing anything.',
};

const resultsDisplay = relative(process.cwd(), resultsPath) || resultsArg;
const reportDisplay = relative(process.cwd(), reportPath) || reportPath;

console.log('SEPAFlow failure triage');
console.log(`Results: ${resultsDisplay}`);
console.log(`Executions: ${passed} passed, ${failed.length} failed, ${skipped} skipped`);

const md = [];
md.push('# SEPAFlow Failure Triage', '');
md.push(
  `- **Executions:** ${failed.length} failed, ${passed} passed, ${skipped} skipped`,
  `- **Classifications:** ${sortedCounts.length ? sortedCounts.map(([c, n]) => `${c}: ${n}`).join(', ') : 'none'}`,
  `- **Source:** \`${resultsDisplay}\``,
  '',
);

if (failed.length === 0) {
  console.log('\nNo failed tests recorded — nothing to triage.');
  md.push('No failed tests recorded — nothing to triage.');
  writeMarkdown(md.join('\n'));
  console.log(`Markdown report: ${reportDisplay}`);
  process.exit(0);
}

console.log('\nClassification summary:');
md.push('## Classification summary', '', '| Classification | Count |', '| --- | ---: |');
for (const [classification, count] of sortedCounts) {
  console.log(`  ${classification}: ${count}`);
  md.push(`| \`${classification}\` | ${count} |`);
}
md.push('', '## Failing tests', '', '| Classification | Project | Test | Location | Error |', '| --- | --- | --- | --- | --- |');

for (const f of failed) {
  console.log(`\n[${f.classification}] ${f.project} › ${f.file}:${f.line} › ${f.title}`);
  console.log(`  Error: ${f.error}`);
  if (f.screenshot) console.log(`  Screenshot: ${f.screenshot}`);
  console.log(`  Guidance: ${guidance[f.classification] ?? guidance['unknown-failure']}`);
  md.push(
    `| \`${f.classification}\` | ${mdCell(f.project)} | ${mdCell(f.title)} | \`${mdCell(f.file)}:${f.line}\` | ${mdCell(f.error)} |`,
  );
}

md.push('', '## Guidance', '');
for (const [classification] of sortedCounts) {
  md.push(`- **\`${classification}\`**: ${guidance[classification] ?? guidance['unknown-failure']}`);
}

md.push(
  '',
  '## Guardrails (AGENTS.md §5)',
  '',
  'AI agents may repair broken locators or flaky waits only when business behavior matches the ticket/spec. Agents are strictly forbidden from weakening assertions, changing expected financial/fee calculations to match buggy output, or adding `test.skip()` / `test.fixme()` to hide a defect. If business logic fails, fail the test and document the defect.',
);

writeMarkdown(md.join('\n'));

console.log('\nGuardrails (AGENTS.md §5): agents may repair locators/flaky waits only; never weaken assertions,');
console.log('never change expected fee/limit calculations, and never add test.skip()/test.fixme() to hide defects.');
console.log(`Markdown report: ${reportDisplay}`);
process.exit(0);
