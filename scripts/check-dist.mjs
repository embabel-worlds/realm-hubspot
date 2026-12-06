import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const manifest = "dist/manifest.json";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function withoutTimestamp(contents) {
  const { generatedAt, ...rest } = JSON.parse(contents);
  if (typeof generatedAt !== "string") {
    throw new Error("Expected a generatedAt timestamp string");
  }
  return rest;
}

try {
  const committed = withoutTimestamp(git("show", `HEAD:${manifest}`));
  const rebuilt = withoutTimestamp(readFileSync(manifest, "utf8"));
  if (!isDeepStrictEqual(committed, rebuilt)) {
    console.error(`${manifest} differs from HEAD (excluding generatedAt).`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Cannot compare ${manifest}: ${error.message}`);
  process.exitCode = 1;
}

const changed = git("diff", "--name-only", "-z", "HEAD", "--", "dist", `:(exclude)${manifest}`);
// Do not use --exclude-standard: dist/node_modules contains shipped output too.
const untracked = git("ls-files", "--others", "-z", "--", "dist");
const differences = (changed + untracked).split("\0").filter(Boolean);
if (differences.length) {
  console.error(`Other dist files differ from HEAD:\n${differences.join("\n")}`);
  process.exitCode = 1;
}

if (process.exitCode) {
  console.error("Rebuild dist and commit the generated changes (including new or removed files).");
} else {
  console.log("Built dist matches HEAD (excluding manifest generatedAt).");
}
