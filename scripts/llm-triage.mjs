#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Optional, zero-breakage LLM PR triage. Every failure path exits 0 so it can never
// turn a red test run into a broken workflow.
const apiKey = (process.env.LLM_API_KEY ?? '').trim();
if (!apiKey) {
  console.log('[llm-triage] LLM_API_KEY is not configured — skipping optional PR triage comment.');
  process.exit(0);
}

const reportPath = resolve(process.env.TRIAGE_REPORT_PATH ?? 'artifacts/triage-report.md');
if (!existsSync(reportPath)) {
  console.log(`[llm-triage] Triage report not found at ${reportPath} — skipping optional PR triage comment.`);
  process.exit(0);
}
const triageReport = readFileSync(reportPath, 'utf8').trim();

const baseUrl = (process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
const model = (process.env.LLM_MODEL ?? 'gpt-4o-mini').trim() || 'gpt-4o-mini';
const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;

const githubToken = (process.env.GITHUB_TOKEN ?? '').trim();
const repo = (process.env.GITHUB_REPOSITORY ?? '').trim();
const prNumber = (process.env.PR_NUMBER ?? '').trim();
const runUrl =
  (process.env.RUN_URL ?? '').trim() ||
  `${(process.env.GITHUB_SERVER_URL ?? 'https://github.com').trim()}/${repo}/actions`;

const systemPrompt = `You are the CI triage assistant for a Playwright QA repository.
Follow the repository's AGENTS.md guardrails strictly:
- locator-drift: only locator or flaky-wait repairs are permitted, and only when business behavior matches the tickets; assertions must remain intact.
- business-assertion-failure: treat as a product defect. NEVER suggest weakening assertions, changing expected fee/total calculations to match buggy app output, or adding test.skip()/test.fixme().
Write a concise, structured Markdown PR comment for the failing CI run with exactly these sections:
## Summary
## Failure classification
## Likely cause / area
## Recommended next action
## Artifacts
Reference test names/counts from the triage report. Remind that any locator-only repair must still satisfy the ticket rules and that business-logic failures stay red until the product is fixed.`;

async function callLlm() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `Repository: ${repo || 'unknown'}\nWorkflow run: ${runUrl}\n\nTriage report (artifacts/triage-report.md):\n\n${triageReport}`,
          },
        ],
      }),
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`LLM endpoint returned HTTP ${response.status}: ${raw.slice(0, 300)}`);
    }
    const data = JSON.parse(raw);
    const content = data?.choices?.[0]?.message?.content;
    const text = Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n')
      : content;
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('LLM response did not contain message content');
    }
    return text.trim();
  } finally {
    clearTimeout(timer);
  }
}

let commentBody;
let mode;
try {
  const llmText = await callLlm();
  mode = `LLM-assisted (${model})`;
  commentBody = `## 🤖 QA Triage — Failure Report

${llmText}

---
<sub>Run: ${runUrl} · Model: \`${model}\` · Source: \`artifacts/triage-report.md\`</sub>`;
} catch (error) {
  mode = 'deterministic fallback';
  console.warn(`[llm-triage] LLM call failed (${error.message}); posting deterministic triage output instead.`);
  commentBody = `## 🤖 QA Triage — Failure Report

> LLM endpoint unavailable; posting deterministic triage output.

${triageReport}

---
<sub>Run: ${runUrl} · Source: \`artifacts/triage-report.md\`</sub>`;
}

if (commentBody.length > 60_000) {
  commentBody = `${commentBody.slice(0, 59_900)}\n\n... (truncated)`;
}

if (!githubToken || !repo || !prNumber) {
  console.log(`[llm-triage] Missing GITHUB_TOKEN/GITHUB_REPOSITORY/PR_NUMBER — skipped posting ${mode} comment.`);
  process.exit(0);
}

try {
  const response = await fetch(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ body: commentBody }),
  });
  if (!response.ok) {
    console.warn(`[llm-triage] GitHub comment API returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    process.exit(0);
  }
  const comment = await response.json();
  console.log(`[llm-triage] Posted ${mode} PR comment: ${comment.html_url ?? '(no url)'}`);
} catch (error) {
  console.warn(`[llm-triage] Failed to post PR comment: ${error.message}`);
}
process.exit(0);
