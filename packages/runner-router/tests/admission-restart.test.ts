import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
const script = resolve("standby/admission-restart.sh");
const unit = "actions.runner.test.service";

function stub(name: string, body: string) {
  writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(root, "bin", name), 0o755);
}

function setup({ body = '{"applied":"on"}', fetchFails = false, pgrep = 1, systemctl = 0 } = {}) {
  writeFileSync(join(root, "body"), body);
  if (fetchFails) writeFileSync(join(root, "curl.fail"), "");
  else rmSync(join(root, "curl.fail"), { force: true });
  writeFileSync(join(root, "pgrep.status"), String(pgrep));
  writeFileSync(join(root, "systemctl.status"), String(systemctl));
}

function run() {
  return spawnSync("/bin/bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      TEST_DIR: root,
      ROUTER_URL: "https://router.example",
      RUNNER_UNIT: unit,
      STATE_FILE: join(root, "applied"),
    },
  });
}

const state = () => (existsSync(join(root, "applied")) ? readFileSync(join(root, "applied"), "utf8") : undefined);
const restarts = () =>
  existsSync(join(root, "systemctl.args")) ? readFileSync(join(root, "systemctl.args"), "utf8").trim().split("\n") : [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "admission-restart-"));
  mkdirSync(join(root, "bin"));
  stub(
    "curl",
    'printf "%s\\n" "$*" >> "$TEST_DIR/curl.args"\n[ ! -f "$TEST_DIR/curl.fail" ] || exit 22\ncat "$TEST_DIR/body"',
  );
  stub("pgrep", '[ "$*" = "-x Runner.Worker" ] || exit 2\nexit "$(cat "$TEST_DIR/pgrep.status")"');
  stub("systemctl", 'printf "%s\\n" "$*" >> "$TEST_DIR/systemctl.args"\nexit "$(cat "$TEST_DIR/systemctl.status")"');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("first run records the admission without restarting", () => {
  setup();
  expect(run().status).toBe(0);
  expect(readFileSync(join(root, "curl.args"), "utf8")).toBe("-fsS --max-time 5 https://router.example/admission\n");
  expect(state()).toBe("on\n");
  expect(restarts()).toEqual([]);
});

it("fetch failure, malformed body or a non on/off value changes nothing", () => {
  for (const options of [{ fetchFails: true }, { body: "not json" }, { body: '{"applied":null}' }, { body: "[]" }]) {
    setup(options);
    expect(run().status).toBe(0);
    expect(state()).toBeUndefined();
    writeFileSync(join(root, "applied"), "off\n");
    expect(run().status).toBe(0);
    expect(state()).toBe("off\n");
    rmSync(join(root, "applied"));
  }
  expect(restarts()).toEqual([]);
});

it("unchanged admission does not restart", () => {
  setup();
  writeFileSync(join(root, "applied"), "on\n");
  expect(run().status).toBe(0);
  expect(restarts()).toEqual([]);
});

it("a change while a job runs, or pgrep fails, is deferred without updating state", () => {
  for (const pgrep of [0, 2]) {
    setup({ pgrep });
    writeFileSync(join(root, "applied"), "off\n");
    expect(run().status).toBe(0);
    expect(state()).toBe("off\n");
  }
  expect(restarts()).toEqual([]);
});

it("a change while idle restarts the runner once and then records it", () => {
  setup();
  writeFileSync(join(root, "applied"), "off\n");
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`admission off -> on: restarted ${unit}\n`);
  expect(restarts()).toEqual([`restart ${unit}`]);
  expect(state()).toBe("on\n");
  expect(run().status).toBe(0);
  expect(restarts()).toHaveLength(1);
});

it("a failed restart leaves state unchanged so the next tick retries", () => {
  setup({ systemctl: 1 });
  writeFileSync(join(root, "applied"), "off\n");
  expect(run().status).not.toBe(0);
  expect(state()).toBe("off\n");
});
