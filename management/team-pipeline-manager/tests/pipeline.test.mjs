import test from "node:test";
import assert from "node:assert/strict";
import { readExceptions, snapshot } from "../scripts/pipeline.mjs";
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
