import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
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
test("test_同名分离不泄露备注完成项只计计划", () => {
  const data = {
    members: ["a", "b"].map((id) => ({ id, name: "同名" })),
    stages: [{ id: "done", isDone: true }],
    tasks: [
      { kind: "IR", id: "ir" },
      {
        kind: "US",
        id: "u",
        stageId: "done",
        assigneeId: "a",
        workload: 5,
        iteration: "2026-12",
      },
      { kind: "US", id: "w", assigneeId: "b", blockedReason: "内部原因" },
      { kind: "US", id: "x", assigneeId: "unknown" },
    ],
    bugs: [{ bugKey: "BUG1", status: "closed" }],
  };
  const result = snapshot(data, 1, "2026-12", header + row, "2026-12-12");
  const [a, b] = result.成员;
  assert.equal(a.月计划人天, 5);
  assert.equal(a.未关闭.length, 0);
  assert.equal(b.临时安排, "无已知例外");
  assert.equal(b.未关闭[0].缺估算, true);
  assert.equal(b.未关闭[0].有阻塞记录, true);
  assert.deepEqual(
    result.未匹配或未分配.map((t) => t.编号),
    ["x"],
  );
  assert.doesNotMatch(JSON.stringify(result), /私人信息|内部原因/);
  assert.throws(
    () => snapshot({ ...data, bugs: null }, 1, "2026-12", header, "2026-12-12"),
    /缺失/,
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
  const members = ["A", "a", "C", "C", null].map((accountId, id) => ({
    accountId,
    id: String(id + 1),
    name: "同名",
  }));
  const report = snapshot(
    { members, tasks: [], bugs: [], stages: [] },
    1,
    "2026-12",
    header,
    "2026-12-12",
  );
  attachOwners(report, members, catalog);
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
    ["Git 无对应登记", "账号重复", "账号重复", "缺少账号"],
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
test("test_跨月分摊开放缺陷及取消项", () => {
  const data = {
    members: [{ id: "a" }],
    stages: [],
    tasks: [
      {
        kind: "US",
        id: "u",
        assigneeId: "a",
        iteration: "2026-11",
        workload: 5,
        monthlyEstimates: { "2026-11": 2, "2026-12": 3 },
      },
      {
        kind: "US",
        id: "c",
        assigneeId: "a",
        iteration: "2026-12",
        workload: 7,
        requirementStatus: "cancelled",
      },
    ],
    bugs: [
      {
        bugKey: "BUG1",
        status: "fixing",
        assigneeId: "a",
        iteration: "2026-12",
        workload: 4,
      },
      {
        bugKey: "BUG2",
        status: "analysis",
        assigneeId: "a",
        iteration: "2026-12",
        workload: 2,
        workflowCancelled: true,
      },
    ],
  };
  const report = (month) =>
    snapshot(data, 1, month, header, "2026-12-12").成员[0];
  assert.equal(report("2026-11").月计划人天, 2);
  assert.equal(report("2026-12").月计划人天, 7);
  assert.deepEqual(
    report("2026-12").未关闭.map((t) => t.编号),
    ["u", "BUG1"],
  );
  assert.equal(report("2026-12").未关闭[1].阶段, "fixing");
});
