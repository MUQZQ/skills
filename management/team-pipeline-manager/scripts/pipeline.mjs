import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
const req = fileURLToPath(
  new URL("../../qeda-req/scripts/req.mjs", import.meta.url),
);
const monthPattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const migrated = new Map([
  ["6", "AIP"],
  ["8", "AIA"],
]);

const arrangements = new Set([
  "暂停接新任务",
  "仅接紧急任务",
  "专项攻关",
  "需要带教",
]);
const heading = "成员标识|临时安排|生效日|截止或复查日|备注";
function validDate(value) {
  const date = new Date(value);
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(date.valueOf()) &&
    date.toISOString().startsWith(value)
  );
}

// 备注永远不进入结果。历史区间只提示复查，临时限制不覆盖月度投入。
export function readExceptions(text, team, ids, today) {
  const active = new Map(),
    expired = new Set(),
    warnings = [];
  const rows = text?.split(/\r?\n/).map((line) => line.trim()) ?? [];
  const start = rows.findIndex(
    (line) => line.replace(/\s/g, "") === "|" + heading + "|",
  );
  if (
    start < 0 ||
    !/^\|(?:\s*:?-{3,}:?\s*\|){5}$/.test(rows[start + 1] ?? "")
  ) {
    return { active, warnings: ["状态表缺失或表头异常，临时安排待核"] };
  }
  for (const [index, line] of rows.entries()) {
    if (index <= start + 1 || !line) continue;
    const cells = line.split("|").map((s) => s.trim());
    const [, key, rule, from, to] = cells;
    if (
      cells.length !== 7 ||
      cells[0] ||
      cells.at(-1) ||
      !/^[^/\s]+\/[^/\s]+$/.test(key) ||
      !arrangements.has(rule) ||
      !validDate(from) ||
      !validDate(to) ||
      from > to
    ) {
      warnings.push("状态表第" + (index + 1) + "行格式待核");
      continue;
    }
    if (!key.startsWith(team + "/")) {
      if (migrated.get(key.split("/")[0]) === team)
        warnings.push("状态表第" + (index + 1) + "行旧成员标识待核");
      continue;
    }
    if (!ids.has(key)) {
      warnings.push("状态表第" + (index + 1) + "行身份待核");
      continue;
    }
    if (to < today) {
      expired.add(key);
      continue;
    }
    if (from > today) continue;
    if (active.has(key)) {
      active.set(key, "限制冲突待核");
      warnings.push(key + " 存在重叠安排");
    } else active.set(key, rule + " 至 " + to);
  }
  for (const key of expired)
    if (!active.has(key)) active.set(key, "已到期待复查");
  return { active, warnings };
}

export function snapshot(plan, search, team, month, text, today) {
  const load = plan.load;
  if (
    !plan.actor ||
    plan.actor !== search.actor ||
    plan.project !== team ||
    search.project !== team ||
    !Number.isSafeInteger(plan.revision) ||
    plan.revision !== search.revision ||
    load?.month !== month ||
    !Array.isArray(load.members) ||
    !Array.isArray(plan.plans) ||
    !Array.isArray(search.items) ||
    search.items.length !== search.total
  )
    throw Error("项目数据缺失或快照不一致");
  const people = new Map();
  for (const m of load.members) {
    if (
      typeof m.user !== "string" ||
      !m.user.trim() ||
      people.has(m.user) ||
      !Number.isFinite(m.days) ||
      !Number.isFinite(m.capacity)
    )
      throw Error("成员标识或负载异常");
    people.set(m.user, { ...m, pending: [] });
  }
  const keys = new Set([...people.keys()].map((user) => team + "/" + user));
  const { active, warnings } = readExceptions(text, team, keys, today);
  const unassigned = [];
  const iterations = Map.groupBy(plan.plans, (p) => p.name);
  for (const item of search.items) {
    if (
      !["US", "BUG"].includes(item.type) ||
      ["已完成", "已关闭", "已拒绝", "重复单"].includes(item.status)
    )
      continue;
    const matches = iterations.get(item.iteration);
    const start = matches?.length === 1 ? matches[0].start?.slice(0, 7) : "";
    const target = monthPattern.test(item.iteration) ? item.iteration : start;
    const pending = people.get(item.owner)?.pending ?? unassigned;
    pending.push({
      编号: item.id,
      阶段: item.status,
      目标月: monthPattern.test(target) ? target : null,
      缺估算: !(item.estimate > 0),
    });
  }
  return {
    团队: team,
    计划月份: month,
    状态日期: today,
    待核: warnings,
    未匹配或未分配: unassigned,
    成员: [...people.values()].map((m) => {
      const key = team + "/" + m.user;
      return {
        成员标识: key,
        账号: m.user,
        临时安排: active.get(key) ?? (warnings.length ? "待核" : "无已知例外"),
        月计划人天: m.days,
        月容量: m.capacity,
        提示:
          m.capacity <= 0
            ? "无产能"
            : m.days > m.capacity
              ? "复核月计划"
              : undefined,
        未关闭: m.pending,
      };
    }),
  };
}

// 按同一提交读取整批对象，避免工作区改动和分支前移影响对账。
export function readOwners(repo) {
  const git = (args, input) =>
    execFileSync("git", ["--no-replace-objects", "-C", repo, ...args], {
      input,
      timeout: 15000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const commit = git([
    "rev-parse",
    "--verify",
    "refs/remotes/origin/main^{commit}",
  ])
    .toString()
    .trim();
  const paths = git([
    "ls-tree",
    "-rz",
    "--name-only",
    commit,
    "--",
    "openspec/features/",
  ])
    .toString()
    .split("\0")
    .filter(
      (p) => p.endsWith(".json") && p !== "openspec/features/_catalog.json",
    );
  if (!paths.length || paths.some((p) => /[\r\n]/.test(p)))
    throw Error("清单路径异常");
  const data = git(
    ["cat-file", "--batch"],
    paths.map((p) => commit + ":" + p + "\n").join(""),
  );
  let offset = 0;
  const records = [];
  for (const path of paths) {
    const end = data.indexOf(10, offset);
    const header = data
      .toString("ascii", offset, end)
      .match(/^[a-f0-9]+ blob (\d+)$/);
    if (!header) throw Error("清单对象不可读");
    const start = end + 1;
    offset = start + Number(header[1]) + 1;
    if (data[offset - 1] !== 10) throw Error("清单截断");
    const { value: v } = JSON.parse(data.toString("utf8", start, offset - 1));
    if (typeof v?.name !== "string" || !v.name.trim())
      throw Error("清单格式异常");
    const category = path.endsWith("/_feature.json");
    const item = {
      名称: v.name,
      路径: path,
      层级: category ? "分类" : "具体特性",
    };
    if (v.owner == null || v.owner === "") {
      if (!category && v.catalog === true)
        records.push({ ...item, 账号: null });
      continue;
    }
    if (
      typeof v.owner !== "string" ||
      !v.owner.trim() ||
      v.owner.trim() !== v.owner
    )
      throw Error("账号格式异常");
    const status = ["已确认", "暂定"].includes(v.ownerStatus)
      ? v.ownerStatus
      : "待核";
    records.push({ ...item, 账号: v.owner, 状态: status });
  }
  if (!records.some((r) => r.账号)) throw Error("无可核对的负责人");
  return { commit, records };
}

export function attachOwners(report, { commit, records }) {
  const owners = Map.groupBy(records, (r) => r.账号);
  const accounts = new Set(report.成员.map((m) => m.账号));
  for (const person of report.成员) {
    const account = person.账号;
    if (!owners.has(account)) {
      person.责任待核 = "Git 无对应登记";
      continue;
    }
    person.责任登记 = owners.get(account);
  }
  const unmatched = records.filter((r) => r.账号 && !accounts.has(r.账号));
  report.Git责任 = {
    提交: commit,
    匹配人数: report.成员.filter((m) => m.责任登记).length,
    未唯一匹配: unmatched,
    未登记负责人: owners.get(null) ?? [],
  };
}

function query(command, ...args) {
  return JSON.parse(
    execFileSync(process.execPath, [req, command, "--no-login", ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 90000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}

async function run(args) {
  const now = new Date();
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(now);

  const {
    values: { repo },
    positionals: [raw, month = today.slice(0, 7), ...extra],
  } = parseArgs({
    args,
    options: { repo: { type: "string" } },
    allowPositionals: true,
  });
  const team = migrated.get(raw) ?? raw;
  if (
    !team ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/.test(team) ||
    !monthPattern.test(month) ||
    extra.length
  )
    throw Error("参数错误");
  const selector = migrated.has(raw) ? ["--team-id", raw] : ["--project", team];
  const plan = query("monthly-plan", ...selector, "--month", month);
  if (!plan.actor || plan.project !== team) throw Error("项目或身份不匹配");
  const search = query("search", ...selector, "--account", plan.actor);
  const path = join(
    homedir(),
    ".cc-switch",
    "local",
    "team-pipeline",
    "成员状态表.md",
  );
  const text = await readFile(path, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const report = snapshot(plan, search, team, month, text, today);
  if (repo) {
    let catalog;
    try {
      catalog = readOwners(repo);
    } catch {
      report.待核.push(
        "Git 责任待核，请核对仓库路径、origin/main 与 openspec/features 清单格式，按技能手工核查",
      );
    }
    if (catalog) attachOwners(report, catalog);
  } else report.待核.push("未指定 --repo，Git 责任待核");
  console.log(
    JSON.stringify({
      观测时间: now.toISOString(),
      修订: plan.revision,
      ...report,
    }),
  );
}
if (
  import.meta.main ??
  (process.argv[1] &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
)
  run(process.argv.slice(2)).catch(() => {
    console.error(
      "管道读取失败，检查项目代号、月份、QEDA Req 登录、项目快照和本地表。不得推断成员空闲。",
    );
    process.exitCode = 1;
  });
