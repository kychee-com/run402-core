/**
 * Every throw in @run402/functions states whose rule it is
 * (functions-helper-errors, "The helper refuses locally only what it alone
 * knows"). A `throw new …`, `throw await …` or `throw factory(…)` in a non-test source carries, on
 * the line above its statement, either
 *
 *   // local-check: <argument | local_state | protects_local | sdk_normalization> — <why>
 *
 * for a refusal only the helper can make, or
 *
 *   // gateway-refusal — <why>
 *
 * for a site that relays the gateway's answer. A rule about what the API
 * accepts is the gateway's, met on Run402 Cloud and Run402 Core alike, never a
 * copy here. A plain rethrow (`throw err`) carries nothing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = dirname(fileURLToPath(import.meta.url));
const KINDS = ["argument", "local_state", "protects_local", "sdk_normalization"] as const;
const MARK = new RegExp(`^// (local-check: (${KINDS.join("|")}) — \\S|gateway-refusal — \\S)`);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

export function unmarkedThrows(src: string, file: string): string[] {
  const lines = src.split("\n");
  const out: string[] = [];
  lines.forEach((line, index) => {
    const code = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    if (!/\bthrow\s+(new\b|await\b|[A-Za-z_$][\w$.]*\s*\()/.test(code)) return;
    if (/^\s*(\/\/|\*)/.test(line)) return;
    for (let at = index - 1; at >= 0; at--) {
      const trim = lines[at]!.trim();
      if (MARK.test(trim)) return;
      if (trim === "" || /[;{}]$/.test(trim)) break;
    }
    // A one-line guard keeps its mark above the `if`.
    const sameLineIf = /^\s*(if\b|\}\s*else\b)/.test(line);
    if (sameLineIf && index > 0 && MARK.test(lines[index - 1]!.trim())) return;
    out.push(`${file}:${index + 1}: ${line.trim()}`);
  });
  return out;
}

describe("every throw in @run402/functions states whose rule it is", () => {
  it("carries a local-check kind or gateway-refusal on the line above", () => {
    const found = walk(SRC).flatMap((f) => unmarkedThrows(readFileSync(f, "utf8"), relative(SRC, f)));
    assert.equal(
      found.length,
      0,
      `${found.length} throw site(s) lack "// local-check: <${KINDS.join(" | ")}> — <why>" or "// gateway-refusal — <why>" on the line above. A rule about what the API accepts belongs to the gateway (Cloud and Core), not the helper:\n${found.join("\n")}`,
    );
  });

  it("reads marks and statement boundaries", () => {
    assert.deepEqual(unmarkedThrows('// local-check: argument — key is the call\'s own\nthrow new Error("x");', "a.ts"), []);
    assert.deepEqual(unmarkedThrows('// gateway-refusal — the answer\nthrow await apiErrorFromResponse(res, "x");', "a.ts"), []);
    assert.equal(unmarkedThrows('const a = 1;\nthrow new Error("x");', "a.ts").length, 1);
    assert.deepEqual(unmarkedThrows("throw err;", "a.ts"), []);
    assert.equal(unmarkedThrows('if (!x) throw invalid("field", "bad");', "a.ts").length, 1);
    assert.deepEqual(unmarkedThrows("const hint = 'use: throw auth.invalidCredentials()';", "a.ts"), []);
    assert.deepEqual(unmarkedThrows('// local-check: local_state — no host\nif (!host) throw new Error("x");', "a.ts"), []);
  });
});
