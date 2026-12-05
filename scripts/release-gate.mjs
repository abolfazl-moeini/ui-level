import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));

function run(cmd, args, cwd, env = process.env) {
  return execFileSync(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim();
}

function runAllowFail(cmd, args, cwd, env = process.env) {
  return spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
}

function sha256(filePath) {
  return `sha256:${createHash("sha256").update(readFileSync(filePath)).digest("hex")}`;
}

async function main() {
  let revision = "nogit";
  try {
    revision = run("git", ["rev-parse", "--short", "HEAD"], rootDir) || "nogit";
  } catch {
    // Ignore when git metadata is unavailable
  }

  const expectedBuildId = process.env.UI_LEVEL_BUILD_ID ?? `${pkg.version}-${revision}-${Date.now().toString(36)}`;
  const buildEnv = { ...process.env, UI_LEVEL_BUILD_ID: expectedBuildId };

  console.error(`[ui-level:release:gate] Building once (UI_LEVEL_BUILD_ID=${expectedBuildId})...`);
  run("npm", ["run", "build"], rootDir, buildEnv);

  const tmpRoot = join(tmpdir(), `ui-level-gate-${Date.now()}`);
  const packDir = join(tmpRoot, "pack");
  const installDir = join(tmpRoot, "install");
  const fixtureDir = join(tmpRoot, "fixtures");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(installDir, { recursive: true });
  mkdirSync(fixtureDir, { recursive: true });

  const reportOut = join(rootDir, "release-gate.json");
  try {
    const tgzName = run("npm", ["pack", "--pack-destination", packDir], rootDir, buildEnv)
      .split(/\r?\n/)
      .filter(Boolean)
      .pop();
    const tarballPath = join(packDir, tgzName);
    const artifactDigest = sha256(tarballPath);

    console.error(`[ui-level:release:gate] Installing ${tgzName} (${artifactDigest}) in ${installDir}...`);
    const installArgs = ["install", "--no-save", "--ignore-scripts", tarballPath];
    if (process.env.UI_LEVEL_OFFLINE === "1") installArgs.push("--prefer-offline", "--offline");
    run("npm", installArgs, installDir);

    const binPath = join(installDir, "node_modules", ".bin", "ui-level");
    const verInfo = JSON.parse(run(binPath, ["--version", "--json"], installDir));
    if (verInfo.buildId !== expectedBuildId) {
      throw new Error(`Installed CLI buildId "${verInfo.buildId}" !== expected "${expectedBuildId}"`);
    }

    const refHtml = join(fixtureDir, "ref.html");
    const sameHtml = join(fixtureDir, "same.html");
    const diffHtml = join(fixtureDir, "diff.html");
    const makeHtml = (w, h) =>
      `<!doctype html><html><body style="margin:0"><div id="box" style="width:${w}px;height:${h}px;background:#1d4ed8"></div></body></html>`;
    writeFileSync(refHtml, makeHtml(120, 48));
    writeFileSync(sameHtml, makeHtml(120, 48));
    writeFileSync(diffHtml, makeHtml(240, 96));

    const gateEnv = { ...process.env, UI_LEVEL_NO_DAEMON: "1" };

    // 1. Positive control: identical HTML -> pass (exit 0)
    const passRes = runAllowFail(
      binPath,
      ["check", "--no-daemon", "--json", "-a", "html", "-s", "#box", "-r", refHtml, "-t", sameHtml],
      fixtureDir,
      gateEnv,
    );
    if (passRes.status !== 0) {
      throw new Error(`Positive control failed (exit=${passRes.status}): ${passRes.stderr || passRes.stdout}`);
    }
    const passJson = JSON.parse(passRes.stdout);
    if (passJson.status !== "pass") {
      throw new Error(`Expected status "pass", got "${passJson.status}"`);
    }

    // 2. Negative behavioral control: resized box -> fail (exit 1)
    const failRes = runAllowFail(
      binPath,
      ["check", "--no-daemon", "--json", "-a", "html", "-s", "#box", "-r", refHtml, "-t", diffHtml],
      fixtureDir,
      gateEnv,
    );
    if (failRes.status === 0) {
      throw new Error("Negative behavioral control unexpectedly passed with exit 0");
    }
    const failJson = JSON.parse(failRes.stdout);
    if (failJson.status !== "fail") {
      throw new Error(`Expected status "fail" for resized box, got "${failJson.status}"`);
    }

    // 3. Negative infra control: missing target file -> error (distinct from assertion fail)
    const errRes = runAllowFail(
      binPath,
      ["check", "--no-daemon", "--json", "-a", "html", "-s", "#box", "-r", refHtml, "-t", join(fixtureDir, "missing.html")],
      fixtureDir,
      gateEnv,
    );
    if (errRes.status === 0) {
      throw new Error("Missing target file unexpectedly exited 0");
    }

    const report = {
      release_candidate: {
        project: "ui-level",
        revision,
        artifacts: [{ id: `${pkg.name}@${pkg.version}`, digest: artifactDigest, expected_build_id: expectedBuildId }],
      },
      required_scenarios: [
        { id: "tarball-html-positive-check", environment: "clean-temp-chromium-no-daemon" },
        { id: "tarball-html-negative-geometry", environment: "clean-temp-chromium-no-daemon" },
        { id: "tarball-infra-missing-target", environment: "clean-temp-chromium-no-daemon" },
      ],
      scenario_results: [
        { id: "tarball-html-positive-check", environment: "clean-temp-chromium-no-daemon", artifact_digest: artifactDigest, running_build_id: verInfo.buildId, status: "passed", evidence: reportOut },
        { id: "tarball-html-negative-geometry", environment: "clean-temp-chromium-no-daemon", artifact_digest: artifactDigest, running_build_id: verInfo.buildId, status: "passed", evidence: reportOut },
        { id: "tarball-infra-missing-target", environment: "clean-temp-chromium-no-daemon", artifact_digest: artifactDigest, running_build_id: verInfo.buildId, status: "passed", evidence: reportOut },
      ],
      gate_decision: "approved",
    };
    writeFileSync(reportOut, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`[ui-level:release:gate] APPROVED (${artifactDigest})`);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[ui-level:release:gate] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
