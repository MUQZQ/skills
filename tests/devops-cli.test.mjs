import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const domain = fileURLToPath(new URL("../management/", import.meta.url));
const cli = "qeda-devops-collaboration/runtime/scripts/devops-collaborate.mjs";

function run(args) {
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  assert.ifError(result.error);
  return result;
}

test("test_直接入口与客户端链接均执行命令且导入无副作用", (t) => {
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
      ok: false,
      error: "UNKNOWN_COLLABORATION_ACTION",
    });
  }
  for (const path of [join(domain, cli), join(link, cli)]) {
    const url = pathToFileURL(path).href;
    const imported = run([
      "--input-type=module",
      "-e",
      "await import(" + JSON.stringify(url) + ")",
      path,
      "check-invalid-command",
      "--no-login",
    ]);
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout + imported.stderr, "");
  }
});
