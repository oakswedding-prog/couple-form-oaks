import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const projectId = "demo-oaks-submission-rules";
const tempDir = await mkdtemp(path.join(os.tmpdir(), "oaks-submission-rules-"));
const configPath = path.join(tempDir, "firebase.json");
const emulatorPorts = {
  auth: 29099,
  firestore: 28080,
  hub: 24400,
  logging: 24500,
};

await writeFile(
  configPath,
  JSON.stringify(
    {
      firestore: { rules: path.join(root, "firestore.rules") },
      emulators: {
        auth: { host: "127.0.0.1", port: emulatorPorts.auth },
        firestore: { host: "127.0.0.1", port: emulatorPorts.firestore },
        hub: { host: "127.0.0.1", port: emulatorPorts.hub },
        logging: { host: "127.0.0.1", port: emulatorPorts.logging },
        ui: { enabled: false },
        singleProjectMode: true,
      },
    },
    null,
    2
  )
);

try {
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@workspace/scripts",
      "exec",
      "firebase",
      "emulators:exec",
      "--project",
      projectId,
      "--config",
      configPath,
      "--only",
      "auth,firestore",
      "node src/submission-rules-emulator-smoke.mjs",
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${emulatorPorts.auth}`,
        FIRESTORE_EMULATOR_HOST: `127.0.0.1:${emulatorPorts.firestore}`,
      },
    }
  );

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
