/**
 * Golden tests for the typed plan schema (src/plan.js).
 *
 *   node tools/test-plan-schema.mjs
 *
 * Fixtures live in tools/fixtures/plans. Every fixture must appear in exactly
 * one expectation table and every expectation must have a fixture, so a new
 * case cannot be added without being asserted (or silently skipped).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

await import("../src/plan.js");
const plan = globalThis.OpenCodeExcelPlan;

let failures = 0;
let checks = 0;
const ok = (name, condition, detail = "") => {
  checks++;
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : "  -> " + detail}`);
  if (!condition) failures++;
};
const check = (name, actual, expected) => {
  checks++;
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `  -> expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "tools", "fixtures", "plans");

/* Fixture -> expected operation names (order matters). */
const VALID = {
  "valid-add-sheet.json": ["addSheet"],
  "valid-version-assumptions.json": ["addSheet"],
  "valid-set-values.json": ["setValues"],
  "valid-set-formulas.json": ["setFormulas"],
  "valid-clear-range.json": ["clearRange"],
  "valid-format-range.json": ["formatRange"],
  "valid-structural-rows.json": ["insertRows"],
  "valid-structural-columns.json": ["deleteColumns"],
  "valid-add-chart.json": ["addChart"],
  "valid-conditional-format.json": ["conditionalFormat"],
  "valid-comments.json": ["comments"],
  "valid-view-settings.json": ["viewSettings"],
  "valid-add-table.json": ["addTable"],
  "valid-sort-range.json": ["sortRange"],
  "valid-freeze-panes.json": ["freezePanes"],
  "valid-rename-delete-sheets.json": ["renameSheet", "deleteSheet"],
  "one-plan-one-prose-fence.txt": ["addSheet"],
};

/* Fixture -> expected first error code. */
const INVALID = {
  "invalid-unknown-top-field.json": "E_UNKNOWN_FIELD",
  "invalid-unknown-op-field.json": "E_UNKNOWN_FIELD",
  "invalid-unknown-op.json": "E_OP_UNKNOWN",
  "invalid-missing-range.json": "E_RANGE_REQUIRED",
  "invalid-values-type.json": "E_TYPE",
  "invalid-version.json": "E_VERSION_UNSUPPORTED",
  "invalid-sort-shape.json": "E_TYPE",
  "invalid-structural-both.json": "E_STRUCTURAL_ARGS",
  "invalid-empty-operations.json": "E_EMPTY_PLAN",
  "invalid-op-not-object.json": "E_OP_NOT_OBJECT",
  "invalid-oversized-range.json": "E_OPERATION_INVALID",
  "invalid-format-missing.json": "E_REQUIRED_FIELD",
  "invalid-chart-type.json": "E_TYPE",
  "invalid-rule-type.json": "E_TYPE",
  "invalid-nested-position.json": "E_UNKNOWN_FIELD",
  "ambiguous-two-plans.txt": "E_AMBIGUOUS_PLAN",
  "no-plan.txt": "E_NO_PLAN",
  "invalid-json.txt": "E_INVALID_JSON",
};

function fixtureText(file) {
  const raw = fs.readFileSync(path.join(FIXTURES, file), "utf8");
  return file.endsWith(".json") ? "```json\n" + raw + "```\n" : raw;
}

/* -------------------------------------------------------------------------- */

console.log("== fixture coverage ==");
{
  const present = fs.readdirSync(FIXTURES).sort();
  const listed = Object.keys(VALID).concat(Object.keys(INVALID)).sort();
  check("every fixture has an expectation", present.filter((file) => listed.indexOf(file) < 0), []);
  check("every expectation has a fixture", listed.filter((file) => present.indexOf(file) < 0), []);
}

console.log("\n== valid plans ==");
for (const file of Object.keys(VALID).sort()) {
  const result = plan.parsePlan(fixtureText(file));
  ok(file, result.ok, result.error);
  if (result.ok) check(file + " operations", result.operations.map((o) => o.op), VALID[file]);
}

console.log("\n== rejected plans ==");
for (const file of Object.keys(INVALID).sort()) {
  const result = plan.parsePlan(fixtureText(file));
  ok(file + " is rejected", !result.ok, "accepted");
  check(file + " code", result.ok ? null : result.errors[0].code, INVALID[file]);
}

console.log("\n== targeted checks ==");
{
  const unknownOp = plan.validatePlanDocument({ operations: [{ op: "nope" }] });
  check("unknown op reports its path", unknownOp.errors[0].path, "$.operations[0].op");

  const unknownField = plan.validatePlanDocument({ operations: [{ op: "addSheet", name: "X", extra: true }] });
  check("unknown field reports its path", unknownField.errors[0].path, "$.operations[0].extra");

  const versioned = plan.validatePlanDocument({ version: plan.PLAN_SCHEMA_VERSION, operations: [{ op: "addSheet", name: "X" }] });
  ok("current schema version is accepted", versioned.ok, JSON.stringify(versioned.errors));

  const longDescription = plan.parsePlan(JSON.stringify({
    operations: [{ op: "addSheet", name: "X", description: "x".repeat(plan.MAX_PLAN_TEXT + 1) }],
  }));
  ok("verbose operation descriptions are still reviewable", longDescription.ok, longDescription.error);
  check("operation descriptions are bounded for review", longDescription.operations[0].description.length, plan.MAX_PLAN_TEXT);
  ok("description shortening is disclosed", longDescription.warnings.some((warning) => /description/.test(warning)));

  const hardLongDescription = plan.parsePlan(JSON.stringify({
    operations: [{ op: "addSheet", name: "X", description: "x".repeat(plan.MAX_PLAN_PROSE_INPUT + 1) }],
  }));
  check("pathological description input is still rejected",
    hardLongDescription.ok ? null : hardLongDescription.errors[0].code, "E_LIMIT");

  const verboseSummary = plan.parsePlan(JSON.stringify({
    summary: "s".repeat(plan.MAX_PLAN_TEXT + 240),
    assumptions: ["a".repeat(plan.MAX_PLAN_TEXT + 10)],
    operations: [{ op: "addSheet", name: "X" }],
  }));
  ok("verbose display prose does not invalidate executable operations", verboseSummary.ok, verboseSummary.error);
  check("verbose summary is bounded for review", verboseSummary.summary.length, plan.MAX_PLAN_TEXT);
  check("verbose assumption is bounded for review", verboseSummary.assumptions[0].length, plan.MAX_PLAN_TEXT);
  ok("summary shortening is disclosed", verboseSummary.warnings.some((warning) => /summary/.test(warning)));

  const tooMany = plan.parsePlan(JSON.stringify({
    operations: new Array(plan.MAX_PLAN_OPERATIONS + 1).fill({ op: "addSheet", name: "X" }),
  }));
  check("operation count is capped", tooMany.ok ? null : tooMany.errors[0].code, "E_LIMIT");

  const bare = plan.parsePlan(JSON.stringify({ operations: [{ op: "addSheet", name: "Notes" }] }));
  ok("bare JSON without a fence still parses", bare.ok, bare.error);

  const proseFence = plan.parsePlan("```tsv\nA\tB\n```\n\n```json\n{\"operations\":[{\"op\":\"addSheet\",\"name\":\"N\"}]}\n```");
  ok("a non-plan fence does not block the plan", proseFence.ok, proseFence.error);

  const missingOps = plan.parsePlan("```json\n{ \"summary\": \"x\" }\n```\n");
  check("missing operations uses a stable code", missingOps.ok ? null : missingOps.errors[0].code, "E_OPERATIONS_REQUIRED");

  const injectedName = "<img src=x onerror=alert(1)>";
  const injection = plan.parsePlan(JSON.stringify({ operations: [{ op: "addSheet", name: injectedName }] }));
  ok("names stay data, not markup", injection.ok && injection.operations[0].name === injectedName, JSON.stringify(injection.errors || []));

  const embeddedSheet = plan.parsePlan("```json\n{\"operations\":[{\"op\":\"setValues\",\"address\":\"Sheet1!A1\",\"values\":[[1]]}]}\n```");
  ok("address with an embedded sheet is accepted", embeddedSheet.ok, JSON.stringify(embeddedSheet.errors || []));

  ["NamedRange", "A:A", "1:10", "XFE1", "A1048577"].forEach((range) => {
    const bounded = plan.parsePlan(JSON.stringify({
      operations: [{ op: "setValues", sheet: "S", range, values: [[1]] }],
    }));
    check("non-A1 or out-of-bounds range " + range + " is rejected",
      bounded.ok ? null : bounded.errors[0].code, "E_RANGE_REQUIRED");
  });

  const structuralWholeRange = plan.parsePlan(JSON.stringify({
    operations: [{ op: "insertRows", sheet: "S", range: "5:7" }],
  }));
  ok("structural whole-row ranges remain explicit and valid", structuralWholeRange.ok, structuralWholeRange.error);

  const badAt = plan.parsePlan(JSON.stringify({ operations: [{ op: "insertRows", sheet: "S", at: 0, count: 1 }] }));
  ok("a zero row index reaches the semantic check", !badAt.ok, "accepted at=0");

  const legacyPartial = plan.parsePlan(JSON.stringify({
    operations: [
      { op: "setValues", sheet: "S", range: "A1", values: [[1]] },
      { op: "setValues", sheet: "S", range: "A2", values: [[2]] },
    ],
  }));
  ok("multi-step plans still parse", legacyPartial.ok && legacyPartial.operations.length === 2, legacyPartial.error);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
