// dist/ is committed, because installs from GitHub use it as it is. This fails
// when src/ changed and dist/ wasn't rebuilt: run `npm run build` and commit dist/.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("dist/ matches a fresh build of src/", () => {
  const out = mkdtempSync(join(tmpdir(), "kiwikv-dist-"));
  try {
    execFileSync(process.execPath, [join("node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json", "--outDir", out]);
    const fresh = readdirSync(out).sort();
    expect(readdirSync("dist").sort()).toEqual(fresh);
    for (const file of fresh) {
      expect(readFileSync(join("dist", file), "utf8"), file).toBe(readFileSync(join(out, file), "utf8"));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);
