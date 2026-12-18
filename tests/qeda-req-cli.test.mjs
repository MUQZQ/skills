import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const domain = fileURLToPath(new URL("../management/", import.meta.url));
const cli = "qeda-req/scripts/req.mjs";

function run(args) {
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  assert.ifError(result.error);
  return result;
}

test("test_直接入口与客户端链接均执行命令", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "客户端 入口-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, "management");
  symlinkSync(domain, link, process.platform === "win32" ? "junction" : "dir");

  // 无效操作在登录和联网前返回，静默退出会使测试失败。
  for (const args of [
    [join(domain, cli)],
    [join(link, cli)],
    ["--preserve-symlinks-main", join(link, cli)],
  ]) {
    const result = run([...args, "check-invalid-command", "--no-login"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.deepEqual(JSON.parse(result.stderr), {
      error: "不支持该命令，请运行 --help",
    });
    const help = run([...args, "--help"]);
    assert.equal(help.status, 0);
    const { reads, mutations } = JSON.parse(help.stdout);
    assert.ok(reads.includes("monthly-plan") && reads.includes("handoff"));
    assert.ok(mutations.includes("create-bug"));
  }
});

test("test_禁止只读命令写入和未知团队迁移", () => {
  for (const args of [
    ["search", "--apply"],
    ["projects", "--team-id", "7"],
  ]) {
    const res = run([join(domain, cli), ...args, "--no-login"]);
    assert.equal(res.status, 1);
    assert.match(JSON.parse(res.stderr).error, /只读命令禁止|已迁移团队/);
  }
});
