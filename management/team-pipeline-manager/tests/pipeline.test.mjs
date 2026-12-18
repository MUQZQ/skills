import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  readExceptions,
  snapshot,
  readOwners,
  attachOwners,
} from "../scripts/pipeline.mjs";
const header =
  "| 成员标识 | 临时安排 | 生效日 | 截止或复查日 | 备注 |\r\n| --- | --- | --- | --- | --- |\r\n";
const row = "| 1/a | 专项攻关 | 2026-12-01 | 2026-12-12 | 私人信息 |\n";
const read = (text, date = "2026-12-12") =>
  readExceptions(text, 1, new Set(["1/a"]), date);
test("test_区间含首尾且到期复查", () => {
  assert.equal(read(header + row, "2026-11-30").active.size, 0);
  for (const day of ["2026-12-01", "2026-12-12"])
    assert.equal(
      read(header + row, day).active.get("1/a"),
      "专项攻关 至 2026-12-12",
    );
  assert.equal(
    read(header + row, "2026-12-13").active.get("1/a"),
    "已到期待复查",
  );
  assert.equal(read(header + row.replace("1/a", "2/a")).active.size, 0);
});
test("test_缺表错行无效日期未知成员与重叠待核", () => {
  for (const text of [
    null,
    header + "坏行",
    header + row.replace("12-01", "11-31"),
    header + row.replace("1/a", "1/c"),
    header + row + row,
  ])
    assert.equal(read(text).warnings.length, 1);
  assert.equal(read(header + row + row).active.get("1/a"), "限制冲突待核");
});
const info = { actor: "viewer", project: "AIP", revision: 1 };
const member = (user) => ({ user, capacity: 10, days: 5 });
const plan = {
  ...info,
  load: { month: "2026-12", members: ["a", "b"].map(member) },
  plans: [{ name: "冲刺", start: "2026-12-01" }],
};
const search = { ...info, total: 0, items: [] };
const reportFor = (monthly = plan, items = search, text = header) =>
  snapshot(monthly, items, "AIP", "2026-12", text, "2026-12-12");

test("test_按账号分配且只保留开放的 US 和 BUG 并隐藏私密文字", () => {
  const items = [
    { type: "IR", id: "ir" },
    { type: "US", id: "u", owner: "a", status: "已完成" },
    { type: "BUG", id: "closed", owner: "b", status: "已关闭" },
    { type: "BUG", id: "dup", owner: "a", status: "重复单" },
    { type: "BUG", id: "no", owner: "b", status: "已拒绝" },
    {
      type: "US",
      id: "w",
      owner: "b",
      status: "进行中",
      title: "内部原因",
      iteration: "冲刺",
    },
    { type: "BUG", id: "x", owner: "unknown", status: "待复测" },
  ];
  const result = reportFor(
    plan,
    { ...info, items, total: items.length },
    header + row.replace("1/a", "AIP/a"),
  );
  const [a, b] = result.成员;
  assert.equal(a.月计划人天, 5);
  assert.equal(a.未关闭.length, 0);
  assert.equal(a.临时安排, "专项攻关 至 2026-12-12");
  assert.equal(b.临时安排, "无已知例外");
  assert.deepEqual(b.未关闭, [
    { 编号: "w", 阶段: "进行中", 目标月: "2026-12", 缺估算: true },
  ]);
  assert.deepEqual(
    result.未匹配或未分配.map((t) => t.编号),
    ["x"],
  );
  assert.doesNotMatch(JSON.stringify(result), /私人信息|内部原因/);
  assert.equal(
    reportFor(plan, search, header + row.replace("1/a", "6/a")).成员[0]
      .临时安排,
    "待核",
  );
});
test("test_拒绝跨账号项目版本或不完整数据", () => {
  for (const diff of [
    { actor: "other" },
    { project: "AIA" },
    { revision: 2 },
    { total: 1 },
    { items: null },
  ])
    assert.throws(() => reportFor(plan, { ...search, ...diff }), /快照不一致/);
  assert.throws(
    () =>
      reportFor({
        ...plan,
        load: { ...plan.load, members: ["a", "a"].map(member) },
      }),
    /成员标识/,
  );
});

test("test_按提交读取中文路径并保留两边的缺口", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "责任 核对-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  const dir = join(repo, "openspec", "features", "分类");
  mkdirSync(dir, { recursive: true });
  const save = (name, fields) =>
    writeFileSync(
      join(dir, name + ".json"),
      JSON.stringify({ value: { name, ...fields } }),
    );
  save("_feature", { owner: "A", ownerStatus: "暂定" });
  save("确认", { owner: "A", ownerStatus: "已确认" });
  save("未定", { owner: "B" });
  save("无主", { catalog: true });
  save("内部", { catalog: false });
  save("同名", { owner: "C", ownerStatus: "待确认" });
  git("add", "openspec/features");
  const tree = git("write-tree");
  const commit = git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit-tree",
    tree,
    "-m",
    "测试",
  );
  assert.throws(() => readOwners(repo));
  git("update-ref", "refs/remotes/origin/main", commit);
  save("确认", { owner: "其他" });
  const catalog = readOwners(repo);
  const members = ["A", "a"].map(member);
  const report = reportFor({ ...plan, load: { ...plan.load, members } });
  attachOwners(report, catalog);
  assert.equal(report.Git责任.提交, commit);
  assert.equal(report.Git责任.匹配人数, 1);
  assert.deepEqual(
    report.成员[0].责任登记.map((r) => [r.层级, r.状态]),
    [
      ["分类", "暂定"],
      ["具体特性", "已确认"],
    ],
  );
  assert.deepEqual(
    report.成员.slice(1).map((m) => m.责任待核),
    ["Git 无对应登记"],
  );
  assert.deepEqual(
    report.Git责任.未登记负责人.map((r) => r.名称),
    ["无主"],
  );
  assert.deepEqual(report.Git责任.未唯一匹配.map((r) => r.账号).sort(), [
    "B",
    "C",
  ]);
  assert.ok(report.Git责任.未唯一匹配.every((r) => r.状态 === "待核"));
});
test("test_直接沿用平台跨月分摊且零产能不视为空闲", () => {
  const members = [{ user: "a", days: 7, capacity: 0 }];
  const [result] = reportFor({ ...plan, load: { ...plan.load, members } }).成员;
  assert.equal(result.月计划人天, 7);
  assert.equal(result.提示, "无产能");
});

// 在进程边界替换网络，实际运行巡检和随包分发的两个只读命令。
test("test_迁移团队通过真实命令取数并拒绝混用不同修订", (t) => {
  const home = mkdtempSync(join(tmpdir(), "巡检-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stub = `
    globalThis.fetch = async (url, options) => {
      const ok = data => Response.json({success:true,data});
      if(url.endsWith("/api/me")) return ok({id:"viewer"});
      if(!url.includes("/queries/")) throw Error("非查询请求");
      const name = url.split("/").at(-1);
      const row = {position_no:1,payload:"{}"};
      const rows = {
        "projects.heads":[{project_key:"team-sandbox-6",code:"AIP",revision:
          process.env.DRIFT && process.argv[2]==="search" ? 2:1,settings:"{}"}],
        "project_members.rows":[{...row,entity_key:"a"}],
        "iterations.rows":[{...row,entity_key:"i",plan_name:"2026-12",payload:JSON.stringify({kind:"迭代计划"})}],
        "req_items.rows":[{...row,entity_key:"BUG1",item_type:"BUG",status:"待复测",assignee:"a",iteration_key:"i",estimate:2}]
      };
      return ok({rows:rows[name]??[]});
    };
  `;
  const cli = fileURLToPath(
    new URL("../scripts/pipeline.mjs", import.meta.url),
  );
  const run = (project, drift) =>
    spawnSync(process.execPath, [cli, project, "2026-12"], {
      timeout: 15000,
      windowsHide: true,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        LOCALAPP_AUTH_HOME: home,
        QEDAWORK_API_KEY: "offline-test",
        DRIFT: drift,
        NODE_OPTIONS:
          "--import=data:text/javascript," + encodeURIComponent(stub),
      },
    });
  for (const project of ["6", "AIP"]) {
    const result = run(project, "");
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.团队, "AIP");
    assert.equal(report.成员[0].月计划人天, 2);
    assert.equal(report.成员[0].未关闭[0].编号, "BUG1");
  }
  const failed = run("AIP", "1");
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /管道读取失败/);
});
