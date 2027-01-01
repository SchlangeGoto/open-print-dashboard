import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tscBin = path.join(mobileDir, "node_modules", "typescript", "bin", "tsc");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "opd-mobile-tests-"));
// Ensure compiled CommonJS test files are never interpreted as ESM by an
// ancestor package.json containing "type": "module".
fs.writeFileSync(path.join(outDir, "package.json"), '{"type":"commonjs"}\n');

function findTestFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".test.js")) {
      results.push(full);
    }
  }
  return results.sort();
}

let exitCode = 0;
try {
  const compile = spawnSync(
    process.execPath,
    [tscBin, "-p", path.join(mobileDir, "tsconfig.test.json"), "--outDir", outDir],
    { cwd: mobileDir, stdio: "inherit" },
  );
  if (compile.error) throw compile.error;
  if (compile.status !== 0) {
    exitCode = compile.status ?? 1;
  } else {
    const testFiles = findTestFiles(path.join(outDir, "tests"));
    if (testFiles.length === 0) {
      console.error("No compiled test files found.");
      exitCode = 1;
    } else {
      const run = spawnSync(process.execPath, ["--test", ...testFiles], {
        cwd: mobileDir,
        stdio: "inherit",
      });
      if (run.error) throw run.error;
      exitCode = run.status ?? 1;
    }
  }
} finally {
  try {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Do not mask the test exit code with a transient temp cleanup error.
  }
}

process.exit(exitCode);
