#!/usr/bin/env node
// Cut a package changelog at release time: move what sits under
// `## Unreleased` beneath a `## <version> (<date>)` heading and leave a fresh,
// empty `## Unreleased` above it.
//
//   node scripts/cut-changelog.mjs <changelog path> <version> <YYYY-MM-DD>
//
// The publish workflows run it right after the version bump, so the packed
// tarball and the bump commit both carry the cut changelog. It is safe to run
// again: an empty `## Unreleased` changes nothing, and neither does a version
// that already has a heading.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const UNRELEASED = /^## Unreleased\s*$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @param {string} text the changelog
 * @param {string} version the version being released, e.g. `1.4.0`
 * @param {string} date the release date in UTC, `YYYY-MM-DD`
 * @returns {{ changed: boolean, text: string, reason?: string }}
 */
export function cutChangelog(text, version, date) {
  if (!VERSION.test(version)) throw new Error(`cut-changelog: not a version: ${JSON.stringify(version)}`);
  if (!DATE.test(date)) throw new Error(`cut-changelog: not a YYYY-MM-DD date: ${JSON.stringify(date)}`);

  const lines = text.split("\n");
  const start = lines.findIndex((line) => UNRELEASED.test(line));
  if (start === -1) throw new Error("cut-changelog: no `## Unreleased` heading");

  const released = lines.some((line) => line === `## ${version}` || line.startsWith(`## ${version} `));
  if (released) return { changed: false, text, reason: `${version} already has a heading` };

  let end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  if (end === -1) end = lines.length;
  const body = lines.slice(start + 1, end);
  if (body.every((line) => line.trim() === "")) {
    return { changed: false, text, reason: "`## Unreleased` is empty" };
  }
  while (body[0].trim() === "") body.shift();

  const cut = [
    ...lines.slice(0, start),
    "## Unreleased",
    "",
    `## ${version} (${date})`,
    "",
    ...body,
    ...lines.slice(end),
  ];
  return { changed: true, text: cut.join("\n") };
}

function main(argv) {
  const [file, version, date] = argv;
  if (!file || !version || !date || argv.length !== 3) {
    console.error("Usage: node scripts/cut-changelog.mjs <changelog path> <version> <YYYY-MM-DD>");
    return 2;
  }
  const result = cutChangelog(readFileSync(file, "utf8"), version, date);
  if (!result.changed) {
    console.log(`${file}: unchanged (${result.reason}).`);
    return 0;
  }
  writeFileSync(file, result.text);
  console.log(`${file}: cut ## ${version} (${date}).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
