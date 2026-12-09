import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cutChangelog } from "./cut-changelog.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "cut-changelog.mjs");

const WITH_ENTRIES = [
  "# Changelog",
  "",
  "## Unreleased",
  "",
  "- Second change.",
  "- First change.",
  "",
  "## 1.2.0 (2026-01-02)",
  "",
  "- Older change.",
  "",
].join("\n");

const CUT = [
  "# Changelog",
  "",
  "## Unreleased",
  "",
  "## 1.3.0 (2026-02-03)",
  "",
  "- Second change.",
  "- First change.",
  "",
  "## 1.2.0 (2026-01-02)",
  "",
  "- Older change.",
  "",
].join("\n");

describe("cutChangelog", () => {
  it("moves the Unreleased entries under a version heading and leaves Unreleased empty", () => {
    const result = cutChangelog(WITH_ENTRIES, "1.3.0", "2026-02-03");
    assert.equal(result.changed, true);
    assert.equal(result.text, CUT);
  });

  it("changes nothing when Unreleased is empty", () => {
    const empty = "# Changelog\n\n## Unreleased\n\n## 1.2.0 (2026-01-02)\n\n- Older change.\n";
    const result = cutChangelog(empty, "1.3.0", "2026-02-03");
    assert.equal(result.changed, false);
    assert.equal(result.text, empty);
  });

  it("is idempotent for the same version", () => {
    const once = cutChangelog(WITH_ENTRIES, "1.3.0", "2026-02-03").text;
    const twice = cutChangelog(once, "1.3.0", "2026-02-04");
    assert.equal(twice.changed, false);
    assert.equal(twice.text, once);
  });

  it("does not cut a version that already has a heading, even with new entries", () => {
    const again = CUT.replace("## Unreleased\n", "## Unreleased\n\n- Landed after the cut.\n");
    const result = cutChangelog(again, "1.3.0", "2026-02-04");
    assert.equal(result.changed, false);
    assert.equal(result.text, again);
  });

  it("cuts an Unreleased section that ends the file", () => {
    const result = cutChangelog("# Changelog\n\n## Unreleased\n\n- Only change.\n", "0.1.0", "2026-02-03");
    assert.equal(result.text, "# Changelog\n\n## Unreleased\n\n## 0.1.0 (2026-02-03)\n\n- Only change.\n");
  });

  it("cuts only the first Unreleased section and ignores a qualified Unreleased heading", () => {
    const text = "# C\n\n## Unreleased\n\n- New.\n\n## Unreleased (paired with something)\n\n- Old.\n";
    const result = cutChangelog(text, "2.0.0", "2026-02-03");
    assert.equal(
      result.text,
      "# C\n\n## Unreleased\n\n## 2.0.0 (2026-02-03)\n\n- New.\n\n## Unreleased (paired with something)\n\n- Old.\n",
    );
  });

  it("refuses a changelog with no Unreleased heading, a bad version and a bad date", () => {
    assert.throws(() => cutChangelog("# Changelog\n\n## 1.0.0\n", "1.0.1", "2026-02-03"), /## Unreleased/);
    assert.throws(() => cutChangelog(WITH_ENTRIES, "next", "2026-02-03"), /version/);
    assert.throws(() => cutChangelog(WITH_ENTRIES, "1.3.0", "3 Feb 2026"), /date/);
  });
});

describe("cut-changelog CLI", () => {
  it("rewrites the file in place, then reports no change on a second run", () => {
    const dir = mkdtempSync(join(tmpdir(), "cut-changelog-"));
    try {
      const file = join(dir, "CHANGELOG.md");
      writeFileSync(file, WITH_ENTRIES);
      const first = execFileSync(process.execPath, [SCRIPT, file, "1.3.0", "2026-02-03"], { encoding: "utf8" });
      assert.match(first, /1\.3\.0 \(2026-02-03\)/);
      assert.equal(readFileSync(file, "utf8"), CUT);
      const second = execFileSync(process.execPath, [SCRIPT, file, "1.3.0", "2026-02-03"], { encoding: "utf8" });
      assert.match(second, /unchanged/);
      assert.equal(readFileSync(file, "utf8"), CUT);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits non-zero without its three arguments", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "CHANGELOG.md"], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage/);
  });
});
