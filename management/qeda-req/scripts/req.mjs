// app/req/capacity.ts
var standard = 22.5;
var round = (n) => Math.round(n * 1e4) / 1e4;
var validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
function thisMonth() {
  const p = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" }).formatToParts(/* @__PURE__ */ new Date());
  return p.find((x) => x.type === "year").value + "-" + p.find((x) => x.type === "month").value;
}
function original(s, user) {
  const people = s.legacy?.records?.members;
  return people?.find((p) => (p.accountId || p.name) === user);
}
function schedule(s, user) {
  return { ...original(s, user)?.monthlyAllocations, ...s.allocations?.[user] };
}
function allocation(s, user, m) {
  if (!s.members.includes(user)) return 0;
  const values = schedule(s, user);
  const last = Object.keys(values).filter((k) => validMonth(k) && k <= m).sort().pop();
  if (last) return values[last];
  const p = original(s, user);
  if (!p) return 0;
  if (p.hidden) return 0;
  return p.defaultAllocation ?? (p.monthlyCapacity != null && p.monthlyCapacity !== 25 ? p.monthlyCapacity / standard : 1);
}
function splitError(i) {
  const entries = Object.entries(i.monthlyEstimates || {});
  if (entries.some(([k, v]) => !validMonth(k) || !Number.isFinite(v) || v < 0)) return "\u8BF7\u68C0\u67E5\u5206\u644A\u6708\u4EFD\u548C\u4EBA\u5929";
  if (entries.reduce((a, [, v]) => a + v, 0) > i.estimate + 1e-8) return "\u8DE8\u6708\u5206\u644A\u5408\u8BA1\u4E0D\u80FD\u8D85\u8FC7\u603B\u9884\u4F30";
  return "";
}
function planMonth(p) {
  if (!p) return "";
  return validMonth(p.name) ? p.name : p.start.slice(0, 7);
}
function load(s, m = thisMonth()) {
  if (!validMonth(m)) throw Error("\u6708\u4EFD\u5E94\u4E3A YYYY-MM");
  const plans = new Map(s.plans.filter((p) => p.kind === "\u8FED\u4EE3\u8BA1\u5212").map((p) => [p.id, planMonth(p)]));
  const items = [];
  let unscheduled = 0, unestimated = 0, unallocated = 0;
  for (const i of s.items) {
    if (!["US", "BUG"].includes(i.type) || ["\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"].includes(i.status)) continue;
    const target = plans.get(i.iteration);
    const split2 = i.monthlyEstimates || {}, explicit = Object.keys(split2).length > 0;
    const days = explicit ? split2[m] || 0 : target === m ? i.estimate : 0;
    if (days > 0) items.push({ owner: i.owner, id: i.id, days });
    if (!["\u5DF2\u5B8C\u6210", "\u5DF2\u5173\u95ED"].includes(i.status)) {
      if (!target && !explicit) unscheduled++;
      if (!i.estimate && (target === m || !target)) unestimated++;
      if (explicit) unallocated += i.estimate - Object.values(split2).reduce((a, v) => a + v, 0);
    }
  }
  const members = s.members.map((user) => {
    const ratio = allocation(s, user, m), capacity2 = round(standard * ratio);
    const rows = items.filter((i) => i.owner === user), days = round(rows.reduce((a, i) => a + i.days, 0));
    return { user, ratio, capacity: capacity2, days, remaining: round(capacity2 - days), pct: capacity2 ? round(days * 100 / capacity2) : null, ids: rows.map((i) => i.id) };
  });
  const total = round(items.reduce((a, i) => a + i.days, 0)), capacity = round(members.reduce((a, i) => a + i.capacity, 0));
  return { month: m, people: members.filter((r) => r.capacity > 0).length, fte: round(capacity / standard), capacity, total, pct: capacity ? round(total * 100 / capacity) : null, unassigned: round(items.filter((i) => !s.members.includes(i.owner)).reduce((a, i) => a + i.days, 0)), unscheduled, unestimated, unallocated: round(unallocated), members };
}

// scripts/req-skill.mjs
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { createHash as createHash2 } from "node:crypto";

// integrations/localapp/req-device-auth-client.mjs
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir, hostname } from "node:os";
import { join, resolve, dirname } from "node:path";
import { readFile, mkdir, writeFile, rename, lstat, rm, open } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
var deviceClientId = "qeda-req";
var inflight = /* @__PURE__ */ new Map();
var memory = /* @__PURE__ */ new Map();
var fail = (code) => {
  throw Object.assign(Error(code), { code });
};
function authOrigin(server2) {
  const u = new URL(server2);
  if (u.origin !== server2 || u.username || u.password || u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) fail("INVALID_LOCALAPP_AUTH_ORIGIN");
  return u.origin;
}
var configRoot = () => resolve(process.env.LOCALAPP_AUTH_HOME ?? join(homedir(), ".localapp", "device-auth"));
var cacheFile = (server2) => join(configRoot(), createHash("sha256").update(deviceClientId + "@" + authOrigin(server2)).digest("hex") + ".json");
async function noSymlink(path) {
  try {
    if ((await lstat(path)).isSymbolicLink()) fail("UNSAFE_AUTH_CACHE_PATH");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function protect(text, decrypt = false) {
  if (process.platform !== "win32") return text;
  const script = `Add-Type -AssemblyName System.Security; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $v=[Console]::In.ReadToEnd(); $e=[Text.Encoding]::UTF8.GetBytes('LocalApp device authorization v1'); ${decrypt ? "$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))" : "$b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($b))"}`;
  return new Promise((yes, no) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      out += s;
    });
    child.stderr.resume();
    child.on("error", () => no(Object.assign(Error("OS_CREDENTIAL_PROTECTION_UNAVAILABLE"), { code: "OS_CREDENTIAL_PROTECTION_UNAVAILABLE" })));
    child.on("close", (code) => code === 0 ? yes(out) : no(Object.assign(Error("OS_CREDENTIAL_PROTECTION_FAILED"), { code: "OS_CREDENTIAL_PROTECTION_FAILED" })));
    child.stdin.end(text);
  });
}
async function load2(server2) {
  const path = cacheFile(server2);
  await noSymlink(dirname(path));
  await noSymlink(path);
  let file, stamp;
  try {
    const meta = await lstat(path);
    stamp = meta.ino + ":" + meta.mtimeMs + ":" + meta.size;
    if (memory.get(server2)?.stamp === stamp) return memory.get(server2).value;
    file = JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") {
      memory.delete(server2);
      return null;
    }
    ;
    fail("INVALID_LOCALAPP_AUTH_CACHE");
  }
  const text = file.protection === "windows-dpapi" ? await protect(file.data, true) : file.protection === "file-permissions" && process.platform !== "win32" ? file.data : null;
  if (text === null) fail("AUTH_CACHE_PROTECTION_MISMATCH");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail("INVALID_LOCALAPP_AUTH_CACHE");
  }
  if (value.issuer !== server2 || value.client_id !== deviceClientId || typeof value.user?.id !== "string" || !/^la_req_access_[-_A-Za-z0-9]{43}$/.test(value.access_token ?? "") || !/^la_req_refresh_[-_A-Za-z0-9]{43}$/.test(value.refresh_token ?? "") || !Number.isFinite(value.expires_at)) fail("INVALID_LOCALAPP_AUTH_CACHE");
  memory.set(server2, { stamp, value });
  return value;
}
async function save(server2, value) {
  const path = cacheFile(server2);
  await noSymlink(dirname(path));
  await mkdir(dirname(path), { recursive: true, mode: 448 });
  await noSymlink(path);
  const tmp = path + "." + randomUUID() + ".tmp", text = JSON.stringify(value), data = JSON.stringify({ version: 1, protection: process.platform === "win32" ? "windows-dpapi" : "file-permissions", data: await protect(text) });
  try {
    const f = await open(tmp, "wx", 384);
    try {
      await f.writeFile(data);
      await f.sync();
    } finally {
      await f.close();
    }
    ;
    await rename(tmp, path);
    memory.delete(server2);
  } finally {
    await rm(tmp, { force: true });
  }
}
async function locked(server2, fn) {
  const lock = cacheFile(server2) + ".lock";
  await mkdir(dirname(lock), { recursive: true, mode: 448 });
  await noSymlink(dirname(lock));
  for (let n = 0; n < 120; n++) {
    try {
      await mkdir(lock, { mode: 448 });
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 384 });
      try {
        return await fn();
      } finally {
        await rm(lock, { recursive: true, force: true });
      }
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      await noSymlink(lock);
      try {
        const owner = JSON.parse(await readFile(join(lock, "owner.json"), "utf8"));
        if (Number.isSafeInteger(owner.pid) && Date.now() - owner.at > 2e3) {
          try {
            process.kill(owner.pid, 0);
          } catch (err) {
            if (err.code === "ESRCH") {
              await rm(lock, { recursive: true, force: true });
              continue;
            }
          }
        }
      } catch {
      }
      ;
      await pause(250);
    }
  }
  fail("LOCALAPP_AUTH_CACHE_BUSY");
}
async function request(server2, path, body, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(authOrigin(server2) + path, { method: body === void 0 ? "GET" : "POST", redirect: "error", headers: body === void 0 ? {} : { "Content-Type": "application/json" }, ...body === void 0 ? {} : { body: JSON.stringify(body) }, signal: AbortSignal.timeout(15e3) });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const allowed = /* @__PURE__ */ new Set(["authorization_pending", "slow_down", "access_denied", "expired_token", "invalid_grant", "invalid_client"]);
    const code = allowed.has(data?.error) ? data.error : "LOCALAPP_AUTH_HTTP_" + r.status;
    throw Object.assign(Error(code), { code, status: r.status });
  }
  return data;
}
async function verify(server2, value, { expectedAccount, fetchImpl = fetch } = {}) {
  if (value.issuer !== server2 || value.client_id !== deviceClientId || value.scope !== "qeda-req" || !/^la_req_access_[-_A-Za-z0-9]{43}$/.test(value.access_token ?? "") || !/^la_req_refresh_[-_A-Za-z0-9]{43}$/.test(value.refresh_token ?? "") || !Number.isFinite(value.expires_at)) fail("INVALID_LOCALAPP_DEVICE_RESPONSE");
  const r = await fetchImpl(server2 + "/api/auth/req-device/me", { headers: { "X-API-Key": value.access_token }, redirect: "error", signal: AbortSignal.timeout(15e3) }), body = await r.json();
  if (!r.ok || body.success !== true || body.data?.id !== value.user?.id || expectedAccount && body.data.id !== expectedAccount || body.data.authorization?.kind !== "localapp-device" || body.data.authorization?.grantId !== value.grant_id) fail("LOCALAPP_DEVICE_IDENTITY_MISMATCH");
  return value;
}
async function openAuthorizationBrowser(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) fail("INVALID_AUTHORIZATION_URL");
  const bin = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open", args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  await new Promise((yes, no) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: "ignore", detached: true });
    child.once("spawn", () => {
      child.unref();
      yes();
    });
    child.once("error", () => no(Object.assign(Error("AUTH_BROWSER_OPEN_FAILED"), { code: "AUTH_BROWSER_OPEN_FAILED" })));
  });
}
async function loginDevice(server2, { fetchImpl = fetch, openBrowser = openAuthorizationBrowser, onProgress = () => {
}, expectedAccount, deviceName = "Agent \xB7 " + hostname(), clock = Date.now, sleep = pause } = {}) {
  authOrigin(server2);
  const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url");
  const pending = await request(server2, "/api/auth/req-device/start", { client_id: deviceClientId, device_name: deviceName, code_challenge: challenge, code_challenge_method: "S256" }, { fetchImpl });
  const verifyUrl = new URL(pending.verification_uri_complete);
  if (pending.issuer !== server2 || pending.client_id !== deviceClientId || verifyUrl.origin !== server2 || verifyUrl.pathname !== "/auth/req-device" || verifyUrl.searchParams.get("user_code") !== pending.user_code || !/^ldc_[-_A-Za-z0-9]{43}$/.test(pending.device_code ?? "") || !Number.isFinite(pending.expires_in) || pending.expires_in < 1 || pending.expires_in > 900) fail("INVALID_LOCALAPP_DEVICE_START");
  const end = clock() + pending.expires_in * 1e3;
  let interval = Math.max(3, Number(pending.interval) || 3) * 1e3;
  await onProgress({ type: "localapp_login_required", verificationUrl: verifyUrl.href, userCode: pending.user_code, expiresAt: end, message: "\u8BF7\u5728 LocalApp \u767B\u5F55\u786E\u8BA4\uFF1B\u5B8C\u6210\u540E\u5F53\u524D Agent \u5C06\u81EA\u52A8\u7EE7\u7EED\u3002" });
  if (openBrowser) await openBrowser(verifyUrl.href);
  while (clock() < end) {
    try {
      const value = await request(server2, "/api/auth/req-device/token", { client_id: deviceClientId, grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: pending.device_code, code_verifier: verifier }, { fetchImpl });
      try {
        await verify(server2, value, { expectedAccount, fetchImpl });
        await locked(server2, () => save(server2, value));
      } catch (e) {
        await request(server2, "/api/auth/req-device/revoke", { client_id: deviceClientId, refresh_token: value.refresh_token }, { fetchImpl }).catch(() => {
        });
        throw e;
      }
      return { ok: true, account: value.user.id, server: server2, grantId: value.grant_id, expiresAt: value.expires_at, mode: "browser", stored: true };
    } catch (e) {
      if (e.code === "slow_down") interval += 5e3;
      else if (e.code !== "authorization_pending") throw e;
    }
    await sleep(Math.min(interval, Math.max(1, end - clock())));
  }
  fail("LOCALAPP_LOGIN_EXPIRED");
}
async function resolveDeviceCredential(server2, { fetchImpl = fetch, clock = Date.now, forceRefresh = false } = {}) {
  authOrigin(server2);
  if (inflight.has(server2)) return inflight.get(server2);
  const job = (async () => {
    const initial = await load2(server2);
    if (!initial) return null;
    if (!forceRefresh && initial.expires_at > clock() + 6e4) return initial.access_token;
    return locked(server2, async () => {
      const value = await load2(server2);
      if (!value) return null;
      if (!forceRefresh && value.expires_at > clock() + 6e4) return value.access_token;
      if (!value.pendingRefreshId) {
        value.pendingRefreshId = randomBytes(24).toString("base64url");
        await save(server2, value);
      }
      try {
        const next = await request(server2, "/api/auth/req-device/token", { client_id: deviceClientId, grant_type: "refresh_token", refresh_token: value.refresh_token, request_id: value.pendingRefreshId }, { fetchImpl });
        if (next.grant_id !== value.grant_id) fail("LOCALAPP_DEVICE_IDENTITY_MISMATCH");
        await verify(server2, next, { expectedAccount: value.user.id, fetchImpl });
        await save(server2, next);
        return next.access_token;
      } catch (e) {
        if (["invalid_grant", "access_denied", "LOCALAPP_DEVICE_IDENTITY_MISMATCH"].includes(e.code)) {
          await rm(cacheFile(server2), { force: true });
          fail("LOCALAPP_LOGIN_REQUIRED");
        }
        ;
        throw e;
      }
    });
  })();
  inflight.set(server2, job);
  try {
    return await job;
  } finally {
    inflight.delete(server2);
  }
}
async function deviceLoginStatus(server2, { validate: validate2 = false, fetchImpl = fetch } = {}) {
  const v = await load2(authOrigin(server2));
  if (!v) return { loggedIn: false, server: server2 };
  let valid = true;
  if (validate2) {
    try {
      const key = await resolveDeviceCredential(server2, { fetchImpl }), r = await fetchImpl(server2 + "/api/auth/req-device/me", { headers: { "X-API-Key": key }, redirect: "error", signal: AbortSignal.timeout(15e3) }), body = await r.json();
      valid = r.ok && body.success === true && body.data?.id === v.user.id && body.data.authorization?.grantId === v.grant_id;
    } catch {
      valid = false;
    }
  }
  return { loggedIn: valid, stored: true, account: v.user.id, server: server2, grantId: v.grant_id, expiresAt: v.expires_at, refreshExpiresAt: v.refresh_expires_at };
}
async function logoutDevice(server2, { fetchImpl = fetch } = {}) {
  authOrigin(server2);
  return locked(server2, async () => {
    const v = await load2(server2);
    if (v) await request(server2, "/api/auth/req-device/revoke", { client_id: deviceClientId, refresh_token: v.refresh_token }, { fetchImpl });
    await rm(cacheFile(server2), { force: true });
    return { ok: true, loggedOut: true, server: server2 };
  });
}
async function platformCredential(server2, { key, fetchImpl, onIdentity = () => {
} } = {}) {
  const explicit = key || process.env.QEDAWORK_API_KEY;
  if (explicit) {
    onIdentity({ mode: "api-key", credentialId: createHash("sha256").update(explicit).digest("hex") });
    return explicit;
  }
  authOrigin(server2);
  const before = await load2(server2), token = await resolveDeviceCredential(server2, { fetchImpl }), after = await load2(server2);
  if (before && after && (before.user.id !== after.user.id || before.grant_id !== after.grant_id)) fail("LOCALAPP_IDENTITY_CHANGED");
  onIdentity(after ? { mode: "device", account: after.user.id, grantId: after.grant_id } : { mode: "none" });
  return token;
}

// app/req/relations.ts
var tables = {
  project_members: ["account_id", "role_name"],
  req_items: ["item_type", "title", "status", "assignee", "priority", "parent_key", "iteration_key", "estimate"],
  iterations: ["plan_name", "release_key", "start_day", "end_day"],
  releases: ["plan_name", "start_day", "end_day"],
  baselines: ["baseline_name", "iteration_key"],
  baseline_items: ["baseline_key", "item_key"],
  comments: ["item_key", "author", "posted_at"],
  operation_logs: ["item_key", "author", "logged_at"],
  source_records: ["source_type", "source_id"],
  review_records: ["item_key", "reviewer", "result"],
  project_extras: ["category"]
};
var names = Object.keys(tables);
function split(doc) {
  const facts = [];
  function row(table, entity, pos, values, payload) {
    const columns = tables[table];
    if (values.length !== columns.length) throw Error("\u5217\u6620\u5C04\u4E0D\u5B8C\u6574 " + table);
    facts.push({ table, entity, pos, values: Object.fromEntries(columns.map((k, n) => [k, values[n] ?? ""])), payload: JSON.stringify(payload), removed: 0 });
  }
  const { items, members, plans, baselines, logs, reviews = [], notices = [], removed = [], legacy, views, reports, ...settings } = doc.store;
  members.forEach((m, n) => row("project_members", m, n, [m, settings.policy?.roles[m] || ""], {}));
  items.forEach((i, n) => {
    const { id, type, title, status, owner, priority, parent, iteration, estimate, comments, ...rest } = i;
    row("req_items", id, n, [type, title, status, owner, priority, parent, iteration, estimate], rest);
    comments.forEach(({ actor, time, body }, j) => row("comments", id + "/" + j, j, [id, actor, time], body));
  });
  plans.forEach((p, n) => {
    const { id, name, start, end, release, ...extra } = p;
    if (p.kind === "\u7248\u672C\u8BA1\u5212") row("releases", id, n, [name, start, end], { ...extra, release });
    else row("iterations", id, n, [name, release, start, end], extra);
  });
  baselines.forEach(({ name, items: items2, iteration, ...extra }, n) => {
    row("baselines", name, n, [name, iteration], extra);
    items2.forEach((i, j) => row("baseline_items", JSON.stringify([name, i.id]), j, [name, i.id], i));
  });
  logs.forEach(({ time, actor, item, message }, n) => row("operation_logs", String(logs.length - n), n - logs.length, [item, actor, time], message));
  reviews.forEach((r, n) => row("review_records", r.itemId + "/" + r.round, n - reviews.length, [r.itemId, r.reviewer, r.result], r));
  for (const [category, array] of Object.entries({ notices, removed, views, reports })) array.forEach((value, n) => row("project_extras", category + "/" + n, n, [category], value));
  if (legacy) {
    const { records, ...meta } = legacy;
    row("project_extras", "source", 0, ["source"], meta);
    const { tasks, bugs, ...other } = records;
    row("source_records", "meta", 0, ["meta", "meta"], other);
    for (const [k, arr] of Object.entries({ tasks, bugs })) arr.forEach((r, n) => {
      const id = r.id;
      row("source_records", k + "/" + id, n, [k, id], r);
    });
  }
  return { settings: JSON.stringify(settings), facts };
}
function delta(doc, previous) {
  const { settings, facts } = split(doc);
  const left = new Map((previous ? split(previous).facts : []).map((r) => [r.table + "/" + r.entity, r]));
  const changes = [];
  for (const r of facts) {
    const key = r.table + "/" + r.entity;
    if (JSON.stringify(left.get(key)) !== JSON.stringify(r)) changes.push(r);
    left.delete(key);
  }
  for (const r of left.values()) changes.push({ ...r, removed: 1, payload: "null" });
  return { settings, facts: changes };
}
function join2(project, settings, facts) {
  const map = new Map(names.map((k) => [k, []]));
  for (const f of facts) map.get(f.table).push(f);
  const rows = (t) => map.get(t).sort((a, b) => a.pos - b.pos);
  const value = (r) => JSON.parse(r.payload);
  const extra = (key) => rows("project_extras").filter((f) => f.values.category === key).map(value);
  const comments = /* @__PURE__ */ new Map();
  for (const r of rows("comments")) {
    const k = String(r.values.item_key), arr = comments.get(k) || [];
    arr.push({ actor: String(r.values.author), time: String(r.values.posted_at), body: value(r) });
    comments.set(k, arr);
  }
  const store = {
    ...JSON.parse(settings),
    members: rows("project_members").map((f) => f.entity),
    items: rows("req_items").map((f) => {
      const v = f.values;
      return { ...value(f), id: f.entity, type: v.item_type, title: v.title, status: v.status, owner: v.assignee, priority: v.priority, parent: v.parent_key, iteration: v.iteration_key, estimate: Number(v.estimate), comments: comments.get(f.entity) || [] };
    }),
    plans: [...rows("iterations"), ...rows("releases")].sort((a, b) => a.pos - b.pos).map((f) => ({ ...value(f), id: f.entity, name: f.values.plan_name, start: f.values.start_day, end: f.values.end_day, ...f.table === "iterations" ? { release: f.values.release_key } : {} })),
    baselines: rows("baselines").map((f) => ({ ...value(f), name: f.entity, iteration: f.values.iteration_key, items: rows("baseline_items").filter((x) => x.values.baseline_key === f.entity).map(value) })),
    logs: rows("operation_logs").map((f) => ({ actor: String(f.values.author), item: String(f.values.item_key), time: String(f.values.logged_at), message: value(f) })),
    reviews: rows("review_records").map(value),
    notices: extra("notices"),
    removed: extra("removed"),
    views: extra("views"),
    reports: extra("reports")
  };
  const meta = extra("source")[0];
  if (meta) {
    const records = rows("source_records");
    store.legacy = { ...meta, records: { ...value(records.find((r) => r.entity === "meta")), tasks: records.filter((r) => r.values.source_type === "tasks").map(value), bugs: records.filter((r) => r.values.source_type === "bugs").map(value) } };
  }
  return { project, store };
}

// app/req/repository.ts
function writes(doc, actor, revision, previous) {
  const { project: { id: project, name, code, description } } = doc;
  const batch = crypto.randomUUID();
  const { facts, settings } = delta(doc, previous);
  const common = { actor, project, batch };
  return {
    begin: { name: "projects.begin", params: { ...common, code, name, description, settings, rev: revision + 1, expected: facts.length } },
    steps: facts.map(({ table, values, entity, pos, removed, payload }) => ({ name: table + ".append", params: { ...common, ...values, entity, pos, removed, payload } })),
    end: { name: "projects.publish", params: common }
  };
}
async function publish(client, doc, actor, revision, previous) {
  const { begin, steps, end } = writes(doc, actor, revision, previous);
  if (await client.mutation(begin) !== 1) return false;
  for (let i = 0; i < steps.length; ) {
    let size = 0;
    const batch = [];
    while (i < steps.length && batch.length < 20) {
      const next = new TextEncoder().encode(JSON.stringify(steps[i])).length;
      if (next > 39e4) throw Error("\u5355\u6761\u6570\u636E\u8D85\u8FC7\u5E73\u53F0\u9650\u5236");
      if (size + next > 39e4) break;
      batch.push(steps[i++]);
      size += next;
    }
    if (batch.length === 1) {
      if (await client.mutation(batch[0]) !== 1) throw Error("\u8BB0\u5F55\u5199\u5165\u5931\u8D25");
    } else await client.batch(batch);
  }
  return await client.mutation(end) === 1;
}
async function loadRows(client, actor, head, fast = false, prior) {
  const project = { id: String(head.project_key), code: String(head.code), name: String(head.name), description: String(head.description) };
  const previous = prior ? split(prior).facts : [];
  const parts = await Promise.all(names.map(async (table) => {
    const history = table === "source_records";
    const rows = new Map(previous.filter((r) => r.table === table).map((r) => [r.entity, r]));
    const suffix = history && fast ? "context" : prior && !history ? "changes" : "rows";
    if (history) rows.clear();
    const params = { actor, project: project.id, rev: Number(head.revision), ...suffix === "changes" ? { since: prior.version } : {} };
    async function page(offset2, limit2) {
      try {
        return await client.query(table + "." + suffix, { ...params, limit: limit2, offset: offset2 });
      } catch (e) {
        if (limit2 === 1 || !/(413|budget|size|large|超限|过大|bytes|limit)/i.test(String(e))) throw e;
        const half = Math.floor(limit2 / 2), first = await page(offset2, half);
        return first.length < half ? first : first.concat(await page(offset2 + half, limit2 - half));
      }
    }
    const limit = fast && !history ? 100 : 50;
    let offset = 0;
    for (; ; ) {
      const width = fast && !prior && table === "req_items" && offset > 0 ? 4 : 1;
      const pages = await Promise.all(Array.from({ length: width }, (_, k) => page(offset + k * limit, limit)));
      for (const batch of pages) for (const r of batch) {
        const entity = String(r.entity_key);
        if (Number(r.removed) === 1) {
          rows.delete(entity);
          continue;
        }
        rows.set(entity, { table, entity, pos: Number(r.position_no), removed: 0, payload: String(r.payload), values: Object.fromEntries(tables[table].map((k) => [k, r[k]])) });
      }
      if (pages.some((p) => p.length < limit)) break;
      offset += limit * width;
    }
    return [...rows.values()];
  }));
  return join2(project, String(head.settings), parts.flat());
}

// app/req/lifecycle.ts
var extraFields = { source: "\u9700\u6C42\u6765\u6E90", feature: "\u6240\u5C5E\u7279\u6027", reporter: "\u63D0\u51FA\u4EBA / \u63D0\u5355\u4EBA", progress: "\u8FDB\u5EA6", progressNote: "\u8FDB\u5C55\u8BF4\u660E", steps: "\u590D\u73B0\u6B65\u9AA4", expected: "\u9884\u671F\u7ED3\u679C", actual: "\u5B9E\u9645\u7ED3\u679C", category: "\u7F3A\u9677\u7C7B\u578B", cause: "\u6839\u56E0\u5206\u6790", impact: "\u5F71\u54CD\u8303\u56F4", evidence: "\u9644\u4EF6\u94FE\u63A5", duplicateOf: "\u91CD\u590D\u5355\u539F\u5355", decision: "\u5904\u7406\u610F\u89C1" };
var exceptional = ["\u5DF2\u6302\u8D77", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"];
function checkLifecycle(s, i, old) {
  if (i.duplicateOf && i.status !== "\u91CD\u590D\u5355" && old?.status !== "\u91CD\u590D\u5355") return "\u8BF7\u5728\u91CD\u590D\u5355\u72B6\u6001\u4E0B\u6307\u5B9A\u539F\u5355";
  if (i.progress && !/^(100|[1-9]?\d)$/.test(i.progress)) return "\u8FDB\u5EA6\u5E94\u4E3A 0 \u5230 100 \u7684\u6574\u6570";
  if (i.evidence && !safeLink(i.evidence)) return "\u8BF7\u586B\u5199\u6709\u6548\u7684 HTTPS \u9644\u4EF6\u94FE\u63A5";
  if (old && old.status !== i.status) {
    if (i.type === "BUG") {
      if ((exceptional.includes(i.status) || exceptional.includes(old.status)) && !i.decision?.trim()) return "\u8BF7\u586B\u5199\u672C\u6B21\u5904\u7406\u539F\u56E0";
    } else {
      if (i.status === "\u5DF2\u5B8C\u6210" && old.status !== "\u5F85\u9A8C\u6536") return "\u8BF7\u5148\u8FDB\u5165\u5F85\u9A8C\u6536";
      if (old.status === "\u5F85\u9A8C\u6536" && i.status !== "\u5DF2\u5B8C\u6210" && !i.decision?.trim()) return "\u8BF7\u586B\u5199\u9A8C\u6536\u9A73\u56DE\u539F\u56E0";
    }
  }
  if (i.type === "BUG" && i.status === "\u91CD\u590D\u5355") {
    const peer = s.items.find((x) => x.id === i.duplicateOf);
    if (!peer || peer.type !== "BUG" || peer.id === i.id || peer.status === "\u91CD\u590D\u5355" || !i.links.includes(peer.id)) return "\u8BF7\u9009\u62E9\u6709\u6548 BUG \u539F\u5355\u5E76\u4FDD\u7559\u5173\u8054";
  }
}
function safeLink(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
  } catch {
    return "";
  }
}
function transition(i, old, actor, time) {
  const { decision, ...rest } = i;
  if (!old || old.status === i.status) return rest;
  if (i.type === "BUG") {
    const body = exceptional.includes(i.status) || exceptional.includes(old.status) ? decision : old.status === "\u5DF2\u5173\u95ED" || old.status === "\u5F85\u590D\u6D4B" ? i.verification : i.status === "\u5F85\u590D\u6D4B" ? i.resolution : "";
    const record = { actor, time, from: old.status, to: i.status, body: (i.status === "\u91CD\u590D\u5355" ? i.duplicateOf + " " : "") + (body?.trim() || ""), version: i.fixed };
    return { ...rest, verification: "", duplicateOf: i.status === "\u91CD\u590D\u5355" ? i.duplicateOf : void 0, regressions: [record, ...old.regressions || []], ...i.status === "\u4FEE\u590D\u4E2D" && ["\u5DF2\u5173\u95ED", "\u5F85\u590D\u6D4B"].includes(old.status) ? { resolution: "", fixed: "" } : {} };
  }
  if (old.status === "\u5F85\u9A8C\u6536") {
    const pass = i.status === "\u5DF2\u5B8C\u6210";
    return { ...rest, ...pass ? { progress: "100" } : {}, acceptance: [{ actor, time, result: pass ? "\u901A\u8FC7" : "\u9A73\u56DE", note: decision?.trim() || "", criteria: i.criteria }, ...old.acceptance || []] };
  }
  return old.status === "\u5DF2\u5B8C\u6210" && rest.progress === "100" ? { ...rest, progress: "" } : rest;
}

// app/req/filters.ts
var titles = { type: "\u7C7B\u578B", id: "\u7F16\u53F7", title: "\u6807\u9898", status: "\u72B6\u6001", severity: "\u4E25\u91CD\u7A0B\u5EA6", priority: "\u4F18\u5148\u7EA7", owner: "\u8D1F\u8D23\u4EBA", iteration: "\u8FED\u4EE3", estimate: "\u4EBA\u5929", end: "\u622A\u6B62\u65E5\u671F", progress: "\u8FDB\u5EA6", feature: "\u6240\u5C5E\u7279\u6027", source: "\u9700\u6C42\u6765\u6E90", category: "\u7F3A\u9677\u7C7B\u578B", creator: "\u63D0\u5355\u4EBA", found: "\u53D1\u73B0\u7248\u672C", fixed: "\u4FEE\u590D\u7248\u672C", tags: "\u6807\u7B7E", parent: "\u4E0A\u7EA7\u7F16\u53F7", start: "\u5F00\u59CB\u65E5\u671F" };
var fields = Object.keys(titles);

// app/req/fields.ts
function rule(s, name) {
  return s.fieldRules && Object.hasOwn(s.fieldRules, name) ? s.fieldRules[name] : { kind: "\u6587\u672C", types: [], required: false, choices: [], disabled: false };
}
var applies = (r, type) => !r.disabled && (!r.types.length || r.types.includes(type));
function checkFields(s, i, old) {
  for (const key of s.fields) {
    const r = rule(s, key), raw = i.fields[key] || "", value = raw.trim();
    if (old && old.type === i.type && raw === (old.fields[key] || "")) continue;
    if (!applies(r, i.type)) {
      if (value) return key + " \u4E0D\u9002\u7528\u4E8E\u6B64\u7C7B\u578B";
      continue;
    }
    if (!value) {
      if (r.required) return "\u8BF7\u586B\u5199 " + key;
      continue;
    }
    if (r.kind === "\u6570\u5B57" && !Number.isFinite(Number(value))) return key + " \u5FC5\u987B\u662F\u6570\u5B57";
    if (r.kind === "\u65E5\u671F" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) return key + " \u8BF7\u4F7F\u7528\u6709\u6548\u7684 YYYY-MM-DD \u65E5\u671F";
    if (r.kind === "\u5355\u9009" && !r.choices.includes(value)) return key + " \u53EF\u9009\u503C\u4E3A " + r.choices.join("\u3001");
  }
  return "";
}

// app/req/notifications.ts
function emit(s, i, actor, time, targets) {
  s.notices ??= [];
  for (const [recipient, message] of targets) {
    if (!recipient || recipient === actor) continue;
    s.notices.unshift({ id: crypto.randomUUID(), actor, recipient, item: i.id, title: i.title, time, message });
  }
}
function activity(s, i, old, actor, time) {
  const targets = /* @__PURE__ */ new Map();
  if (old && i.status !== old.status) {
    for (const who of [i.owner, i.creator, ...i.watchers]) targets.set(who, "\u5C06\u72B6\u6001\u6539\u4E3A" + i.status);
  }
  if (i.comments.length > (old?.comments.length ?? 0)) {
    const body = i.comments[0].body;
    for (const who of [i.owner, i.creator, ...i.watchers]) targets.set(who, "\u6DFB\u52A0\u4E86\u8BC4\u8BBA");
    for (const who of s.members) {
      if (body.split("@").slice(1).some((part) => part.startsWith(who) && (!part.slice(who.length) || /^[\s，。！？、,:：]/u.test(part.slice(who.length)))))
        targets.set(who, "\u5728\u8BC4\u8BBA\u4E2D\u63D0\u5230\u4E86\u4F60");
    }
  }
  if (i.owner !== old?.owner) targets.set(i.owner, "\u5C06\u5DE5\u4F5C\u9879\u6307\u6D3E\u7ED9\u4F60");
  emit(s, i, actor, time, targets);
}

// app/req/model.ts
var day = () => new Date(Date.now() - (/* @__PURE__ */ new Date()).getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
var now = () => (/* @__PURE__ */ new Date()).toLocaleString("zh-CN", { hour12: false });
var complete = (i) => i.status === "\u5DF2\u5B8C\u6210" || i.type === "BUG" && ["\u5DF2\u5173\u95ED", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"].includes(i.status);
var bugStates = ["\u5F85\u5206\u6790", "\u4FEE\u590D\u4E2D", "\u5F85\u590D\u6D4B", "\u5DF2\u5173\u95ED", "\u5DF2\u6302\u8D77", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"];
function flow(s, type) {
  if (type !== "BUG") return s.flows;
  const defaults = { "\u5F85\u5206\u6790": ["\u4FEE\u590D\u4E2D", "\u5DF2\u6302\u8D77", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"], "\u4FEE\u590D\u4E2D": ["\u5F85\u590D\u6D4B", "\u5DF2\u6302\u8D77", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355"], "\u5F85\u590D\u6D4B": ["\u5DF2\u5173\u95ED", "\u4FEE\u590D\u4E2D"], "\u5DF2\u5173\u95ED": ["\u4FEE\u590D\u4E2D"], "\u5DF2\u6302\u8D77": ["\u5F85\u5206\u6790", "\u4FEE\u590D\u4E2D"], "\u5DF2\u62D2\u7EDD": ["\u5F85\u5206\u6790"], "\u91CD\u590D\u5355": ["\u5F85\u5206\u6790"] };
  if (!s.bugFlows) return defaults;
  return { ...defaults, ...s.bugFlows };
}
var statesFor = (s, type) => type === "BUG" ? bugStates : s.states;
var severityLevels = ["\u81F4\u547D", "\u4E25\u91CD", "\u4E00\u822C", "\u8F7B\u5FAE"];
function legacySeverity(code) {
  const n = ["P0", "P1", "P2", "P3"].indexOf(code);
  if (n < 0) throw Error("\u65E0\u6CD5\u8BC6\u522B\u539F\u4E25\u91CD\u7A0B\u5EA6");
  return severityLevels[n];
}
function nextId(s, type, date = day()) {
  const value = numberFor([...s.items, ...(s.removed ?? []).map((r) => r.item)], type, date);
  const prefix = type + date.slice(0, 7).replace("-", "");
  const high = s.legacy?.counters[prefix] || 0;
  return Number(value.slice(prefix.length)) > high ? value : prefix + String(high + 1).padStart(4, "0");
}
function recycle(s, id, actor) {
  const item = s.items.find((i) => i.id === id);
  if (!item) throw Error("\u5DE5\u4F5C\u9879\u5DF2\u4E0D\u5B58\u5728");
  if (s.items.some((i) => i.duplicateOf === id)) throw Error("\u8BF7\u5148\u91CD\u65B0\u5904\u7406\u5173\u8054\u7684\u91CD\u590D\u5355");
  if (s.items.some((i) => i.parent === id)) throw Error("\u8BF7\u5148\u5904\u7406\u4E0B\u7EA7\u5DE5\u4F5C\u9879\uFF0C\u518D\u79FB\u5165\u56DE\u6536\u7AD9");
  const time = now();
  const snapshot = structuredClone(item);
  for (const r of s.removed || []) if (r.item.links.includes(id) && !snapshot.links.includes(r.item.id)) snapshot.links.push(r.item.id);
  s.removed ??= [];
  s.removed.unshift({ item: snapshot, actor, time });
  s.items = s.items.filter((i) => i.id !== id).map((i) => ({ ...i, links: i.links.filter((v) => v !== id) }));
  s.logs.unshift({ actor, time, item: id, message: "\u79FB\u5165\u56DE\u6536\u7AD9 " + item.title });
}
function restore(s, id, actor) {
  const record = s.removed?.find((r) => r.item.id === id);
  if (!record || s.items.some((i) => i.id === id)) throw Error("\u539F\u7F16\u53F7\u4E0D\u53EF\u6062\u590D");
  const item = structuredClone(record.item);
  if (item.parent && !s.items.some((i) => i.id === item.parent)) throw Error("\u8BF7\u5148\u6062\u590D\u4E0A\u7EA7 " + item.parent);
  item.links = [.../* @__PURE__ */ new Set([...item.links, ...s.items.filter((i) => i.links.includes(id)).map((i) => i.id)])].filter((k) => s.items.some((i) => i.id === k));
  for (const peer of s.items) if (item.links.includes(peer.id) && !peer.links.includes(id)) peer.links.push(id);
  s.items.unshift(item);
  s.removed = s.removed?.filter((r) => r.item.id !== id);
  s.logs.unshift({ actor, time: now(), item: id, message: "\u6062\u590D " + item.title });
}
var nextType = { RR: "IR", IR: "US" };
function numberFor(items, type, date) {
  const prefix = type + date.slice(0, 7).replace("-", "");
  const n = items.filter((i) => i.id.startsWith(prefix)).reduce((v, i) => Math.max(v, Number(i.id.slice(prefix.length)) || 0), 0);
  return prefix + String(n + 1).padStart(4, "0");
}
function draft(s, type, user, parent) {
  return { id: nextId(s, type), type, title: "", status: statesFor(s, type)[0], owner: parent?.owner || user, creator: user, ...type === "BUG" ? { priority: "", severity: "\u4E00\u822C" } : { priority: "P2" }, parent: parent?.id || "", start: "", end: "", iteration: "", estimate: 0, description: "", criteria: "", found: "", fixed: "", tags: "", watchers: [], links: [], fields: {}, comments: [] };
}
function validate(s, i, old) {
  if (!i.title.trim()) return "\u8BF7\u586B\u5199\u6807\u9898";
  const issue = checkFields(s, i, old);
  if (issue) return issue;
  if (!s.types.includes(i.type) || !statesFor(s, i.type).includes(i.status) || !s.members.includes(i.owner) && !(old?.legacy && !old.owner && !i.owner)) return "\u8BF7\u68C0\u67E5\u7C7B\u578B\u3001\u72B6\u6001\u548C\u8D1F\u8D23\u4EBA";
  if (i.start && i.end && i.start > i.end) return "\u7ED3\u675F\u65E5\u671F\u65E9\u4E8E\u5F00\u59CB\u65E5\u671F";
  if (i.parent && !s.items.some((p) => p.id === i.parent && nextType[p.type] === i.type)) return "\u8BF7\u9009\u62E9\u6709\u6548\u7684\u4E0A\u7EA7\u9700\u6C42";
  if (i.iteration && !s.plans.some((p) => p.id === i.iteration && p.kind === "\u8FED\u4EE3\u8BA1\u5212")) return "\u8BF7\u9009\u62E9\u6709\u6548\u8FED\u4EE3";
  const iteration = s.plans.find((p) => p.id === i.iteration);
  if (iteration?.phase === "\u5DF2\u5173\u95ED" && (!old || old.iteration !== i.iteration || !complete(i))) return "\u4E0D\u80FD\u5411\u5DF2\u5173\u95ED\u7684\u8FED\u4EE3\u6392\u5165\u5DE5\u4F5C\uFF0C\u91CD\u5F00\u65F6\u8BF7\u540C\u65F6\u6539\u9009\u8FED\u4EE3";
  if (!(old?.legacy && old.iteration === i.iteration && old.start === i.start && old.end === i.end) && iteration && (i.start && i.start < iteration.start || i.end && i.end > iteration.end)) return "\u65E5\u671F\u8D85\u51FA\u6240\u9009\u8FED\u4EE3\uFF0C\u8BF7\u5728\u8BE6\u60C5\u8C03\u6574\u65E5\u671F\u6216\u6539\u9009\u8FED\u4EE3";
  if (!Number.isFinite(i.estimate) || i.estimate < 0) return "\u9884\u4F30\u4EBA\u5929\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570";
  if (old && old.type !== i.type) return "\u5DF2\u521B\u5EFA\u7684\u5DE5\u4F5C\u9879\u4E0D\u80FD\u66F4\u6362\u7C7B\u578B";
  if (i.type === "BUG" && !severityLevels.includes(i.severity ?? "") && !(old && !old.severity && !i.severity)) return "\u8BF7\u9009\u62E9\u4E25\u91CD\u7A0B\u5EA6";
  const previous = old?.status || statesFor(s, i.type)[0];
  if (!old && ["\u5DF2\u5B8C\u6210", "\u5DF2\u62D2\u7EDD", "\u91CD\u590D\u5355", "\u5DF2\u6302\u8D77", "\u5DF2\u5173\u95ED"].includes(i.status)) return "\u65B0\u5EFA\u5DE5\u4F5C\u9879\u4E0D\u80FD\u76F4\u63A5\u6D41\u8F6C\u5230\u8BE5\u72B6\u6001";
  if (previous !== i.status && !flow(s, i.type)[previous]?.includes(i.status)) return "\u5F53\u524D\u72B6\u6001\u4E0D\u5141\u8BB8\u6B64\u6D41\u8F6C";
  if (i.type === "BUG") {
    if ([i.found, i.fixed].some((k) => k && !s.plans.some((p) => p.kind === "\u7248\u672C\u8BA1\u5212" && p.id === k))) return "\u8BF7\u9009\u62E9\u672C\u9879\u76EE\u7684\u7248\u672C";
    if (previous !== i.status && i.status === "\u5DF2\u5173\u95ED" && previous !== "\u5F85\u590D\u6D4B") return "\u8BF7\u5148\u5B8C\u6210\u590D\u6D4B";
    if (previous !== i.status && i.status === "\u5F85\u590D\u6D4B" && !i.resolution?.trim()) return "\u8BF7\u5728\u7F3A\u9677\u8BE6\u60C5\u586B\u5199\u4FEE\u590D\u8BF4\u660E";
    if (previous !== i.status && ["\u5F85\u590D\u6D4B", "\u5DF2\u5173\u95ED"].includes(previous) && !i.verification?.trim()) return "\u8BF7\u5728\u7F3A\u9677\u8BE6\u60C5\u586B\u5199\u672C\u6B21\u590D\u6D4B\u7ED3\u679C\u6216\u91CD\u5F00\u539F\u56E0";
  }
  if (splitError(i)) return splitError(i);
  const issue2 = checkLifecycle(s, i, old);
  if (issue2) return issue2;
  if (i.type === "US" && complete(i) && !i.criteria.trim() && !(old?.legacy && complete(old) && !old.criteria)) return "\u5B8C\u6210\u7528\u6237\u6545\u4E8B\u524D\u8BF7\u586B\u5199\u9A8C\u6536\u6807\u51C6";
  return "";
}
function save2(s, changes, actor) {
  if (!actor.trim()) throw Error("\u8BF7\u5148\u9009\u62E9\u5F53\u524D\u8EAB\u4EFD");
  const members = s.members.includes(actor) ? s.members : [...s.members, actor];
  const updated = /* @__PURE__ */ new Map();
  for (const change of changes) {
    const old = s.items.find((i) => i.id === change.id);
    const error = validate({ ...s, members }, change, old);
    if (error) throw Error(change.id + " " + error);
    if (s.removed?.some((r) => r.item.id === change.id)) throw Error("\u5DE5\u4F5C\u9879\u5728\u56DE\u6536\u7AD9\u4E2D");
    updated.set(change.id, transition(change, old, actor, now()));
  }
  for (const change of changes) {
    const old = s.items.find((i) => i.id === change.id);
    for (const id of /* @__PURE__ */ new Set([...old?.links || [], ...change.links])) {
      const peer = updated.get(id) || s.items.find((i) => i.id === id);
      if (!peer || peer.id === change.id) throw Error("\u5173\u8054\u5BF9\u8C61\u65E0\u6548");
      if (change.links.includes(id) === !!old?.links.includes(id)) continue;
      const links = peer.links.filter((x) => x !== change.id);
      if (change.links.includes(id)) links.push(change.id);
      updated.set(id, { ...peer, links });
    }
  }
  for (const row of s.items) {
    const i = updated.get(row.id) || row;
    if (i.status === "\u91CD\u590D\u5355" && i.duplicateOf) {
      const peer = updated.get(i.duplicateOf) || s.items.find((x) => x.id === i.duplicateOf);
      if (!peer?.links.includes(i.id) || peer.status === "\u91CD\u590D\u5355") throw Error("\u8BF7\u5148\u91CD\u65B0\u5904\u7406\u91CD\u590D\u5355 " + i.id);
    }
  }
  for (const change of changes) {
    const old = s.items.find((i) => i.id === change.id);
    const labels = { ...extraFields, monthlyEstimates: "\u8DE8\u6708\u5206\u644A", blockedReason: "\u963B\u585E\u539F\u56E0", nextStep: "\u4E0B\u4E00\u6B65", inProgressStage: "\u6267\u884C\u9636\u6BB5", resolution: "\u4FEE\u590D\u8BF4\u660E", verification: "\u590D\u6D4B\u7ED3\u8BBA", title: "\u6807\u9898", status: "\u72B6\u6001", severity: "\u4E25\u91CD\u7A0B\u5EA6", priority: "\u4F18\u5148\u7EA7", owner: "\u8D1F\u8D23\u4EBA", iteration: "\u8FED\u4EE3", parent: "\u4E0A\u7EA7", start: "\u5F00\u59CB\u65E5\u671F", end: "\u622A\u6B62\u65E5\u671F", estimate: "\u4EBA\u5929", criteria: "\u9A8C\u6536\u6807\u51C6", description: "\u63CF\u8FF0", watchers: "\u5173\u6CE8", links: "\u5173\u8054", comments: "\u8BC4\u8BBA", fields: "\u81EA\u5B9A\u4E49\u5B57\u6BB5", found: "\u53D1\u73B0\u7248\u672C", fixed: "\u4FEE\u590D\u7248\u672C", tags: "\u6807\u7B7E" };
    const details = old ? Object.keys(labels).filter((k) => JSON.stringify(old[k]) !== JSON.stringify(change[k])).map((k) => ["owner", "priority", "severity", "status", "progress", "feature", "reporter"].includes(k) ? labels[k] + " " + (old[k] || "\u672A\u586B\u5199") + " \u2192 " + (change[k] || "\u672A\u586B\u5199") : labels[k]).join("\u3001") : "";
    if (!old || details) activity(s, change, old, actor, now());
    if (!old || details) s.logs.unshift({ actor, time: now(), item: change.id, message: old ? "\u4FEE\u6539" + details : "\u521B\u5EFA " + change.title });
  }
  s.members = members;
  s.items = [...changes.filter((i) => !s.items.some((o) => o.id === i.id)), ...s.items].map((i) => updated.get(i.id) || i);
}
function schedule2(s, item, iteration) {
  const previous = s.plans.find((p) => p.id === item.iteration);
  const next = s.plans.find((p) => p.id === iteration);
  const inherited = !item.start && !item.end || !!previous && item.start === previous.start && item.end === previous.end;
  return inherited ? { ...item, iteration, start: next?.start || "", end: next?.end || "" } : { ...item, iteration };
}
function differences(a, b) {
  const fields2 = { ...extraFields, title: "\u6807\u9898", type: "\u7C7B\u578B", description: "\u63CF\u8FF0", criteria: "\u9A8C\u6536\u6807\u51C6", parent: "\u4E0A\u7EA7", severity: "\u4E25\u91CD\u7A0B\u5EA6", priority: "\u4F18\u5148\u7EA7", owner: "\u8D1F\u8D23\u4EBA", iteration: "\u8FED\u4EE3", start: "\u5F00\u59CB\u65E5\u671F", end: "\u622A\u6B62\u65E5\u671F", estimate: "\u9884\u4F30\u4EBA\u5929", tags: "\u6807\u7B7E", found: "\u53D1\u73B0\u7248\u672C", fixed: "\u4FEE\u590D\u7248\u672C", fields: "\u6269\u5C55\u5B57\u6BB5", links: "\u5173\u8054\u9879" };
  return Object.keys(fields2).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => ({ field: k, label: fields2[k], before: a[k], after: b[k] }));
}
var editFields = { ...extraFields, monthlyEstimates: "\u8DE8\u6708\u5206\u644A", blockedReason: "\u963B\u585E\u539F\u56E0", nextStep: "\u4E0B\u4E00\u6B65", inProgressStage: "\u6267\u884C\u9636\u6BB5", title: "\u6807\u9898", owner: "\u8D1F\u8D23\u4EBA", severity: "\u4E25\u91CD\u7A0B\u5EA6", priority: "\u4F18\u5148\u7EA7", status: "\u72B6\u6001", iteration: "\u8FED\u4EE3", start: "\u5F00\u59CB\u65E5\u671F", end: "\u622A\u6B62\u65E5\u671F", parent: "\u4E0A\u7EA7\u9700\u6C42", description: "\u9700\u6C42\u63CF\u8FF0", criteria: "\u9A8C\u6536\u6807\u51C6", estimate: "\u9884\u4F30\u4EBA\u5929", tags: "\u6807\u7B7E", found: "\u53D1\u73B0\u7248\u672C", fixed: "\u4FEE\u590D\u7248\u672C", fields: "\u6269\u5C55\u5B57\u6BB5", links: "\u5173\u8054\u5DE5\u4F5C\u9879", resolution: "\u4FEE\u590D\u8BF4\u660E", verification: "\u590D\u6D4B\u7ED3\u8BBA" };

// app/req/permissions.ts
function roleOf(s, user) {
  if (!user) return "\u53EA\u8BFB";
  if (!s.policy) return "\u7BA1\u7406\u5458";
  return Object.hasOwn(s.policy.roles, user) ? s.policy.roles[user] : s.policy.fallback;
}
function checkPolicy(policy) {
  if (!policy) return;
  if (!["\u534F\u4F5C\u8005", "\u53EA\u8BFB"].includes(policy.fallback) || !policy.roles || Array.isArray(policy.roles)) throw Error("\u6743\u9650\u683C\u5F0F\u65E0\u6548");
  if (!Object.values(policy.roles).includes("\u7BA1\u7406\u5458")) throw Error("\u81F3\u5C11\u4FDD\u7559\u4E00\u540D\u7BA1\u7406\u5458");
  for (const [user, role] of Object.entries(policy.roles)) if (!user.trim() || !["\u7BA1\u7406\u5458", "\u534F\u4F5C\u8005", "\u53EA\u8BFB"].includes(role)) throw Error("\u65E0\u6548\u7684\u9879\u76EE\u89D2\u8272");
}
var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function authorize(before, after, actor) {
  const role = roleOf(before, actor);
  if (role === "\u53EA\u8BFB") throw Error("\u5F53\u524D\u9879\u76EE\u4E3A\u53EA\u8BFB");
  if (after.policy !== void 0 && after.policy === null) throw Error("\u6743\u9650\u683C\u5F0F\u65E0\u6548");
  checkPolicy(after.policy);
  if (role === "\u534F\u4F5C\u8005") {
    const restricted = ["policy", "archived", "fields", "fieldRules", "flows", "bugFlows", "types", "states"];
    if (restricted.some((k) => !same(before[k], after[k]))) throw Error("\u9879\u76EE\u914D\u7F6E\u4EC5\u7BA1\u7406\u5458\u53EF\u4FEE\u6539");
    const expected = before.members.includes(actor) ? before.members : [...before.members, actor];
    if (!same(before.members, after.members) && !same(expected, after.members)) throw Error("\u6210\u5458\u4EC5\u7BA1\u7406\u5458\u53EF\u7BA1\u7406");
  }
}

// app/req/review.ts
function reviewState(s, r) {
  const current = s.items.find((i) => i.id === r.itemId);
  if (!current) return "\u5DF2\u79FB\u51FA";
  if (r.result === "\u64A4\u56DE") return r.result;
  if (differences(r.scope, current).length) return "\u7248\u672C\u5DF2\u53D8\u5316";
  return r.result;
}
function latest(s, id) {
  return s.reviews?.find((r) => r.itemId === id);
}
function dueReview(s, item, user) {
  const r = latest(s, item.id);
  return !!r && r.reviewer === user && reviewState(s, r) === "\u5F85\u8BC4\u5BA1";
}
function todo(s, item, user) {
  return item.owner === user && !complete(item) || dueReview(s, item, user);
}

// app/req/assistant.ts
var str = (v) => typeof v === "string" ? v.trim() : "";
var props = { month: "\u6708\u4EFD YYYY-MM\uFF0C\u9ED8\u8BA4\u5F53\u6708", parent: "\u4E0A\u7EA7\u9700\u6C42\u7F16\u53F7", link: "\u5173\u8054\u5DE5\u4F5C\u9879\u7F16\u53F7", id: "\u5DE5\u4F5C\u9879\u7F16\u53F7", query: "\u7F16\u53F7\u6216\u6807\u9898\u5173\u952E\u8BCD", type: "RR\u3001IR\u3001US\u3001BUG", owner: "\u8D1F\u8D23\u4EBA\u8D26\u53F7", iteration: "\u8FED\u4EE3\u540D\u79F0", status: "\u72B6\u6001", title: "\u6807\u9898", description: "\u63CF\u8FF0\u6216\u590D\u73B0\u6B65\u9AA4", criteria: "\u9A8C\u6536\u6807\u51C6", severity: "\u81F4\u547D\u3001\u4E25\u91CD\u3001\u4E00\u822C\u3001\u8F7B\u5FAE", priority: "P0 \u81F3 P3", found: "\u53D1\u73B0\u7248\u672C\u540D\u79F0", fixed: "\u4FEE\u590D\u7248\u672C\u540D\u79F0", feature: "\u6240\u5C5E\u7279\u6027", source: "\u9700\u6C42\u6765\u6E90", reporter: "\u63D0\u51FA\u4EBA\u6216\u63D0\u5355\u4EBA", statusNote: "\u5904\u7406\u6216\u9A8C\u6536\u8BF4\u660E", resolution: "\u4FEE\u590D\u8BF4\u660E", verification: "\u590D\u6D4B\u7ED3\u8BBA\u6216\u91CD\u5F00\u539F\u56E0", steps: "\u590D\u73B0\u6B65\u9AA4", expected: "\u9884\u671F\u7ED3\u679C", actual: "\u5B9E\u9645\u7ED3\u679C", cause: "\u6839\u56E0\u5206\u6790", impact: "\u5F71\u54CD\u8303\u56F4", category: "\u7F3A\u9677\u7C7B\u578B", progress: "\u767E\u5206\u6BD4\u6574\u6570\u6587\u672C", progressNote: "\u8FDB\u5C55\u8BF4\u660E" };
function assistantTools(read) {
  const schemas = [];
  const handlers = {};
  function add(name, description, fields2, required, run2) {
    schemas.push({ name, description, parameters: { type: "object", properties: Object.fromEntries(fields2.map((k) => [k, { type: "string", description: props[k] }])), required } });
    handlers[name] = async (a = {}) => {
      try {
        const ctx = read();
        if (!ctx.user || !ctx.project.id) throw Error("\u8BF7\u5148\u767B\u5F55\u5E76\u9009\u62E9\u9879\u76EE");
        if (required.some((k) => !str(a[k]))) throw Error("\u8BF7\u8865\u5168 " + required.map((k) => props[k]).join("\u3001"));
        return { project: ctx.project.code, result: run2(ctx, a) };
      } catch (e) {
        return { error: e instanceof Error ? e.message : "\u64CD\u4F5C\u5931\u8D25" };
      }
    };
  }
  function summary(c, i) {
    const plan = (id) => c.s.plans.find((p) => p.id === id)?.name || "";
    return { id: i.id, title: i.title.slice(0, 160), type: i.type, status: i.status, owner: i.owner, iteration: plan(i.iteration), priority: i.priority, severity: i.severity, found: plan(i.found), fixed: plan(i.fixed), feature: i.feature ?? i.fields.\u539F\u7279\u6027, progress: i.progress, reporter: i.reporter || i.creator, estimate: i.estimate, end: i.end };
  }
  function item(c, a) {
    const i = c.s.items.find((i2) => i2.id === str(a.id).toUpperCase());
    if (!i) throw Error("\u5F53\u524D\u9879\u76EE\u672A\u627E\u5230\u8BE5\u7F16\u53F7");
    return i;
  }
  add("getCurrentContext", "\u67E5\u770B\u5F53\u524D\u9879\u76EE\u3001\u8D26\u53F7\u3001\u9875\u9762\u548C\u6B63\u5728\u67E5\u770B\u7684\u7F16\u53F7", [], [], (c) => ({ account: c.user, name: c.project.name, page: c.page, id: c.selected, readonly: c.readonly }));
  for (const mine of [true, false]) add(mine ? "listMyWorkItems" : "searchWorkItems", mine ? "\u6211\u7684\u672A\u5B8C\u6210\u4E8B\u9879\u548C\u5F85\u8BC4\u5BA1" : "\u5F53\u524D\u9879\u76EE\u641C\u7D22\uFF0C\u652F\u6301\u7EC4\u5408\u7B5B\u9009", ["query", "type", "owner", "status", "iteration"], [], (c, a) => {
    const rows = c.s.items.filter((i) => (!mine || todo(c.s, i, c.user)) && (!str(a.type) || i.type === str(a.type).toUpperCase()) && (!str(a.owner) || i.owner === str(a.owner)) && (!str(a.status) || i.status === str(a.status)) && (!str(a.iteration) || summary(c, i).iteration === str(a.iteration)) && (i.id + " " + i.title).toLowerCase().includes(str(a.query).toLowerCase()));
    return { total: rows.length, items: rows.slice(0, 25).map((i) => summary(c, i)) };
  });
  add("getWorkItem", "\u6309\u7F16\u53F7\u67E5\u770B\u5DF2\u4FDD\u5B58\u7684\u8BE6\u60C5", ["id"], ["id"], (c, a) => {
    const i = item(c, a);
    return { ...summary(c, i), parent: i.parent, links: i.links, source: i.source, progressNote: i.progressNote, steps: i.steps, actual: i.actual, expected: i.expected, cause: i.cause, impact: i.impact, resolution: i.resolution, acceptance: i.acceptance?.[0], lastTransition: i.regressions?.[0], description: i.description.slice(0, 3e3), criteria: i.criteria.slice(0, 1500) };
  });
  add("getMonthlyLoad", "\u6708\u5EA6\u4EBA\u5458\u8BA1\u5212\u8D1F\u8F7D\u3001\u6295\u5165\u6BD4\u4F8B\u3001\u5269\u4F59\u4EA7\u80FD\u3001\u8D85\u8F7D\u548C\u7F3A\u9879\uFF0C\u975E\u5B9E\u9645\u5DE5\u65F6", ["month"], [], (c, a) => load(c.s, str(a.month) || void 0));
  add("getMonthlyPlan", "\u67E5\u770B\u8FED\u4EE3\u3001\u7248\u672C\u548C\u5DE5\u4F5C\u9879\u6570", [], [], (c) => c.s.plans.map((p) => ({ name: p.name, kind: p.kind, start: p.start, end: p.end, count: c.s.items.filter((i) => i.iteration === p.id || i.found === p.id || i.fixed === p.id).length })));
  add("openWorkItem", "\u5728\u9875\u9762\u6253\u5F00\u5DE5\u4F5C\u9879", ["id"], ["id"], (c, a) => {
    if (c.busy) throw Error("\u8BF7\u5148\u5173\u95ED\u5F53\u524D\u8868\u5355");
    c.open(item(c, a));
    return "\u5DF2\u6253\u5F00";
  });
  add("prepareWorkItem", "\u9884\u586B\u8868\u5355\uFF0C\u7F16\u8F91\u4F20 id\uFF0C\u65B0\u5EFA\u4F20 type \u548C title\u3002\u4E0D\u80FD\u76F4\u63A5\u4FDD\u5B58\u3002", ["parent", "link", "status", "statusNote", "feature", "source", "reporter", "resolution", "verification", "steps", "expected", "actual", "cause", "impact", "category", "progress", "progressNote", "id", "type", "title", "description", "criteria", "owner", "iteration", "priority", "severity", "found", "fixed"], [], (c, a) => {
    if (c.readonly || c.busy) throw Error("\u5F53\u524D\u9879\u76EE\u53EA\u8BFB\u6216\u5DF2\u6709\u8868\u5355\u6253\u5F00");
    const type = str(a.type).toUpperCase();
    if (!str(a.id) && (!c.s.types.includes(type) || !str(a.title))) throw Error("\u8BF7\u6307\u5B9A\u7C7B\u578B\u548C\u6807\u9898");
    const i = str(a.id) ? structuredClone(item(c, a)) : draft(c.s, type, c.user);
    if (type && type !== i.type) throw Error("\u7C7B\u578B\u4E0D\u5339\u914D");
    for (const k of ["feature", "reporter", "title", "description", "criteria", "owner", "priority", "severity"]) if (str(a[k])) i[k] = str(a[k]);
    const details = i.type === "BUG" ? ["resolution", "verification", "steps", "expected", "actual", "cause", "impact", "category"] : ["source", "progress", "progressNote"];
    for (const k of details) if (str(a[k])) i[k] = str(a[k]);
    if (str(a.parent)) {
      const parent = item(c, { id: a.parent });
      if (!(parent.type === "RR" && i.type === "IR" || parent.type === "IR" && i.type === "US")) throw Error("\u4E0A\u7EA7\u9700\u6C42\u7C7B\u578B\u4E0D\u5339\u914D");
      i.parent = parent.id;
    }
    if (str(a.link)) {
      const peer = item(c, { id: a.link });
      if (peer.id === i.id) throw Error("\u4E0D\u80FD\u5173\u8054\u81EA\u8EAB");
      i.links = [.../* @__PURE__ */ new Set([...i.links, peer.id])];
    }
    if (str(a.status) && str(a.status) !== i.status) {
      if (!str(a.id) || !flow(c.s, i.type)[i.status]?.includes(str(a.status))) throw Error("\u5F53\u524D\u72B6\u6001\u4E0D\u5141\u8BB8\u6B64\u6D41\u8F6C");
      i.status = str(a.status);
      i.decision = str(a.statusNote);
    }
    if (i.owner && i.owner !== c.user && !c.s.members.includes(i.owner)) throw Error("\u8BF7\u6838\u5B9E\u8D1F\u8D23\u4EBA\u8D26\u53F7");
    if (i.priority && !/^P[0-3]$/.test(i.priority)) throw Error("\u4F18\u5148\u7EA7\u65E0\u6548");
    if (i.type !== "BUG" && (str(a.severity) || str(a.found) || str(a.fixed))) throw Error("\u4EC5\u7F3A\u9677\u652F\u6301\u4E25\u91CD\u7A0B\u5EA6\u548C\u7F3A\u9677\u7248\u672C");
    if (i.severity && !severityLevels.includes(i.severity)) throw Error("\u4E25\u91CD\u7A0B\u5EA6\u65E0\u6548");
    for (const k of ["iteration", "found", "fixed"]) if (str(a[k])) {
      const p = c.s.plans.filter((p2) => p2.name === str(a[k]) && p2.kind === (k === "iteration" ? "\u8FED\u4EE3\u8BA1\u5212" : "\u7248\u672C\u8BA1\u5212"));
      if (p.length !== 1) throw Error("\u8BF7\u786E\u8BA4\u8FED\u4EE3\u6216\u7248\u672C\u540D\u79F0");
      if (k === "iteration") {
        if (p[0].phase === "\u5DF2\u5173\u95ED") throw Error("\u8FED\u4EE3\u5DF2\u5173\u95ED");
        Object.assign(i, schedule2(c.s, i, p[0].id));
      } else i[k] = p[0].id;
    }
    c.open(i);
    return "\u4EC5\u9884\u586B\uFF0C\u5C1A\u672A\u4FDD\u5B58\uFF0C\u8BF7\u7528\u6237\u6838\u5BF9\u8868\u5355\u540E\u4FDD\u5B58";
  });
  return { schemas, handlers };
}

// scripts/req-skill.mjs
var server = "https://qedai.df2cloud.com";
var base = "/serve/zhongjunwen/qeda-req/api/";
var reads = ["check-access", "projects", "my-items", "search", "context", "bug-context", "requirement-context", "bug-versions", "monthly-plan", "handoff"];
var mutations = ["create-requirement", "create-us", "create-bug", "edit-requirement", "edit-bug", "set-bug-status", "reassign-bug", "update-progress", "delete-bug", "restore-bug"];
var hash = (x) => createHash2("sha256").update(JSON.stringify(x)).digest("hex");
function check(test, message) {
  if (!test) throw Error(message);
}
async function run() {
  const { positionals, values: o } = parseArgs({ allowPositionals: true, options: Object.fromEntries(["month", "team-id", "project", "id", "query", "type", "owner", "status", "iteration", "scope", "file", "request-id", "version", "account", "apply", "no-browser", "no-login", "help"].map((k) => [k, { type: ["apply", "no-browser", "no-login", "help"].includes(k) ? "boolean" : "string" }])) });
  const alias = /* @__PURE__ */ new Map([["create-rr", "create-requirement"], ["business-context", "context"], ["update-task-progress", "update-progress"]]);
  const op = alias.get(positionals[0]) || positionals[0];
  if (o["team-id"]) {
    check(!o.project && ["6", "8"].includes(o["team-id"]), "\u8BF7\u4EC5\u6307\u5B9A\u4E00\u4E2A\u5DF2\u8FC1\u79FB\u56E2\u961F\u6216\u9879\u76EE\u4EE3\u53F7");
    o.project = "team-sandbox-" + o["team-id"];
  }
  if (!op || o.help) return { reads, mutations, login: ["login", "login-status", "logout"], usage: "COMMAND --project CODE [--id ID] [--file JSON --request-id UUID] [--apply --version PREVIEW]" };
  check(positionals.length === 1 && [...reads, ...mutations, "login", "login-status", "logout"].includes(op), "\u4E0D\u652F\u6301\u8BE5\u547D\u4EE4\uFF0C\u8BF7\u8FD0\u884C --help");
  const write = mutations.includes(op);
  check(write || !o.apply, "\u53EA\u8BFB\u547D\u4EE4\u7981\u6B62 --apply");
  const login = () => loginDevice(server, { expectedAccount: o.account, ...o["no-browser"] ? { openBrowser: null } : {}, onProgress: (p) => console.error(JSON.stringify({ verificationUrl: p.verificationUrl, expiresAt: p.expiresAt })) });
  if (op === "login-status") return deviceLoginStatus(server, { validate: true });
  if (op === "logout") return logoutDevice(server);
  if (op === "login") await login();
  let key = await platformCredential(server);
  if (!key && !o["no-login"]) {
    await login();
    key = await platformCredential(server);
  }
  check(key, "\u8BF7\u5148\u767B\u5F55 LocalApp");
  async function call(path, body) {
    const r = await fetch(server + path, { method: body ? "POST" : "GET", headers: { "X-API-Key": key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : void 0, redirect: "error", signal: AbortSignal.timeout(25e3) });
    const result = await r.json().catch(() => null);
    check(r.ok && result?.success, "LocalApp " + r.status + " " + (result?.code || "\u8BF7\u6C42\u5931\u8D25") + " " + path.split("/").pop());
    return result.data;
  }
  const actor = (await call(key.startsWith("la_req_access_") ? "/api/auth/req-device/me" : "/api/me")).id;
  check(actor && (!o.account || o.account === actor), "\u767B\u5F55\u8D26\u53F7\u4E0D\u7B26");
  const c = {
    query: async (n, params) => (await call(base + "queries/" + n, { params })).rows,
    mutation: async (step) => (await call(base + "mutations/" + step.name, { params: step.params })).changes,
    batch: async (mutations2) => {
      const result = await call(base + "mutations/_transaction", { mutations: mutations2 });
      if (Array.isArray(result)) check(result.every((r) => r.changes === 1), "\u5199\u5165\u4E0D\u5B8C\u6574");
    }
  };
  async function heads() {
    const out = [];
    for (let offset = 0; ; offset += 50) {
      const rows = await c.query("projects.heads", { actor, offset, limit: 50 });
      out.push(...rows);
      if (rows.length < 50) return out;
    }
  }
  const list = await heads();
  if (["login", "projects", "check-access"].includes(op)) return { actor, projects: list.map((h2) => ({ project: h2.code, name: h2.name, revision: h2.revision })) };
  const candidates = list.filter((h2) => [h2.code, h2.project_key].includes(o.project));
  check(candidates.length === 1, "\u8BF7\u7528 projects \u6838\u5BF9 --project \u9879\u76EE\u4EE3\u53F7");
  const h = candidates[0], revision = Number(h.revision);
  const doc = await loadRows(c, actor, h, true), s = doc.store;
  const info = { actor, project: h.code, revision, role: roleOf(s, actor) };
  const id = o.id?.toUpperCase(), item = s.items.find((i) => i.id === id);
  const ctx = { s, user: actor, project: doc.project, page: "\u672C\u5730 Agent", readonly: info.role === "\u53EA\u8BFB" };
  const summary = (i) => ({ id: i.id, title: i.title, type: i.type, status: i.status, owner: i.owner, priority: i.priority, severity: i.severity, iteration: s.plans.find((p) => p.id === i.iteration)?.name || "", estimate: i.estimate, progress: i.progress, end: i.end });
  if (op === "my-items" || op === "search") {
    check(!o.scope || ["all", "created", "todo"].includes(o.scope), "scope \u65E0\u6548");
    const items = s.items.filter((i) => op === "search" || (o.scope === "all" ? i.owner === actor || i.creator === actor || i.reporter === actor || todo(s, i, actor) : o.scope === "created" ? i.creator === actor || i.reporter === actor : todo(s, i, actor))).map(summary).filter((i) => ["type", "status", "iteration", "owner"].every((k) => !o[k] || o[k] === i[k]) && (!o.query || (i.id + " " + i.title).toLowerCase().includes(o.query.toLowerCase())));
    return { ...info, total: items.length, items };
  }
  if (op === "bug-versions" || op === "monthly-plan") return { ...info, ...op === "monthly-plan" ? { load: load(s, o.month) } : {}, plans: s.plans.filter((p) => p.kind === (op === "bug-versions" ? "\u7248\u672C\u8BA1\u5212" : "\u8FED\u4EE3\u8BA1\u5212")).map((p) => ({ name: p.name, start: p.start, end: p.end, phase: p.phase, days: s.items.filter((i) => ["US", "BUG"].includes(i.type) && i.iteration === p.id).reduce((n, i) => n + i.estimate, 0) })) };
  if (!write) {
    check(item && (!op.startsWith("bug") || item.type === "BUG") && (op !== "requirement-context" || item.type !== "BUG"), "\u5F53\u524D\u9879\u76EE\u6CA1\u6709\u5339\u914D\u5DE5\u4F5C\u9879");
    if (op === "handoff") check(["US", "BUG"].includes(item.type), "\u8BF7\u5B9A\u4F4D US \u6216 BUG");
    const detail = await assistantTools(() => ctx).handlers.getWorkItem({ id });
    return { ...info, ...detail.result, comments: item.comments, allowed: flow(s, item.type)[item.status], ...op === "handoff" ? { next: "\u4EC5\u63D0\u4F9B\u5DE5\u4F5C\u9879\u4E0A\u4E0B\u6587\uFF0C\u987B\u5728\u5B9E\u9645\u4ED3\u5E93\u6838\u5BF9\u539F\u751F\u53D8\u66F4\u3001\u89C4\u683C\u548C\u5F00\u53D1\u6388\u6743\u3002" } : {} };
  }
  check(!s.archived && !ctx.readonly, "\u9879\u76EE\u5DF2\u5F52\u6863\u6216\u8D26\u53F7\u53EA\u8BFB");
  const request2 = o["request-id"];
  check(/^[a-zA-Z0-9._-]{8,100}$/.test(request2 || ""), "\u9700\u8981\u7A33\u5B9A\u7684 --request-id");
  const raw = o.file ? readFileSync(o.file, "utf8").replace(/^\uFEFF/, "") : "{}";
  const data = JSON.parse(raw);
  check(data && typeof data === "object" && !Array.isArray(data), "\u9700\u8981 JSON \u5BF9\u8C61");
  const marker = "req:" + hash([actor, request2]) + ":", signature = marker + hash([op, id, Object.entries(data).sort()]);
  const prior = s.logs.find((l) => l.actor === actor && l.message.startsWith(marker));
  if (prior) {
    check(prior.message === signature, "\u8BF7\u6C42\u7F16\u53F7\u5DF2\u7528\u4E8E\u5176\u4ED6\u5185\u5BB9");
    return { ...info, replayed: true, id: prior.item };
  }
  const creating = op.startsWith("create-");
  const target = op === "restore-bug" ? s.removed?.find((r) => r.item.id === id)?.item : item;
  check(creating ? !id : !!target, "\u8BF7\u6838\u5BF9\u65B0\u589E\u6216\u7F16\u8F91\u7F16\u53F7");
  if (target) check(op.includes("bug") ? target.type === "BUG" : target.type !== "BUG", "\u5DE5\u4F5C\u9879\u7C7B\u578B\u4E0D\u7B26");
  const next = structuredClone(doc);
  let change;
  if (["delete-bug", "restore-bug"].includes(op)) {
    check(!Object.keys(data).length, "\u56DE\u6536\u64CD\u4F5C\u4E0D\u63A5\u53D7\u5176\u4ED6\u5B57\u6BB5");
    if (op === "delete-bug") check(!target.links.length && !target.legacy && !target.parent, "\u4EC5\u5141\u8BB8\u56DE\u6536\u65E0\u5173\u8054\u7684\u672C\u5730\u7F3A\u9677");
    (op === "delete-bug" ? recycle : restore)(next.store, id, actor);
    change = target;
  } else {
    const type = target?.type || (op === "create-bug" ? "BUG" : op === "create-us" ? "US" : data.type || "RR");
    check(["RR", "IR", "US", "BUG"].includes(type) && (!data.type || data.type === type) && (op !== "create-requirement" || type !== "BUG"), "\u7C7B\u578B\u4E0D\u7B26");
    const tools = assistantTools(() => ({ ...ctx, open: (i) => {
      change = i;
    } }));
    const fields2 = tools.schemas.find((t) => t.name === "prepareWorkItem").parameters.properties;
    if (positionals[0] === "create-rr") check(type === "RR", "create-rr \u4EC5\u767B\u8BB0 RR");
    const clear = [];
    const aliases = type === "BUG" ? { foundInVersion: "found", fixedInVersion: "fixed", note: "description" } : { sourceChannel: "source", acceptanceCriteria: "criteria", workload: "estimate", design: "description" };
    for (const [from, to] of Object.entries(aliases)) if (Object.hasOwn(data, from)) {
      check(!Object.hasOwn(data, to), "\u91CD\u590D\u5B57\u6BB5 " + to);
      data[to] = data[from];
      delete data[from];
    }
    if (type === "BUG") {
      if (typeof data.severity === "string" && /^P[0-3]$/.test(data.severity)) data.severity = legacySeverity(data.severity);
      for (const k of ["found", "fixed", "priority"]) if (data[k] === null) {
        clear.push(k);
        delete data[k];
      }
    }
    if (typeof data.progress === "number") data.progress = String(data.progress);
    const extra = ["estimate", "tags", "blockedReason", "nextStep", "evidence", "duplicateOf"];
    for (const [k, v] of Object.entries(data)) {
      check(k !== "id" && (Object.hasOwn(fields2, k) || extra.includes(k)), "\u4E0D\u652F\u6301\u5B57\u6BB5 " + k);
      check(k === "estimate" ? Number.isFinite(v) : typeof v === "string" && v.trim().length > 0, "\u65E0\u6548\u503C " + k);
      check(!(type === "BUG" ? ["source", "progress", "progressNote", "parent", "criteria"] : ["resolution", "verification", "steps", "expected", "actual", "cause", "impact", "category", "duplicateOf", "severity", "found", "fixed"]).includes(k), "\u7C7B\u578B\u4E0D\u652F\u6301\u5B57\u6BB5 " + k);
    }
    if (op === "set-bug-status") check(data.status, "\u8BF7\u586B\u5199 status");
    if (op === "reassign-bug") check(data.owner, "\u8BF7\u586B\u5199 owner");
    const result = await tools.handlers.prepareWorkItem({ ...data, id, type });
    check(change, result.error || "\u672A\u751F\u6210\u5DE5\u4F5C\u9879");
    for (const k of clear) change[k] = "";
    for (const k of extra) if (Object.hasOwn(data, k)) change[k] = data[k];
    if (change.duplicateOf) change.links = [.../* @__PURE__ */ new Set([...change.links, change.duplicateOf])];
    if (creating) check(!s.items.some((i) => i.type === type && i.title.trim() === change.title.trim()), "\u53D1\u73B0\u540C\u6807\u9898\u539F\u5355\uFF0C\u8BF7\u5148\u641C\u7D22\u6838\u5BF9");
    save2(next.store, [change], actor);
  }
  authorize(s, next.store, actor);
  next.store.logs.unshift({ actor, item: change.id, time: (/* @__PURE__ */ new Date()).toISOString(), message: signature });
  const plan = writes(next, actor, revision, doc);
  check(!plan.steps.some((x) => x.name === "source_records.append"), "\u7981\u6B62\u4FEE\u6539\u8FC1\u79FB\u6765\u6E90");
  const version = hash([actor, h.project_key, revision, signature, change.id]);
  if (!o.apply) return { ...info, preview: true, version, id: change.id, before: target && summary(target), operation: op, fields: JSON.parse(raw), normalized: data, after: op === "delete-bug" ? "\u56DE\u6536\u7AD9" : summary(change) };
  check(o.version === version, "\u7248\u672C\u6216\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8");
  check(await publish(c, next, actor, revision, doc), "\u9879\u76EE\u7248\u672C\u51B2\u7A81\uFF0C\u8BF7\u91CD\u8BFB");
  const head = (await heads()).find((r) => r.project_key === h.project_key);
  const saved = (await loadRows(c, actor, head, true)).store;
  check(saved.logs.some((l) => l.actor === actor && l.message === signature && l.item === change.id), "\u672A\u786E\u8BA4\u63D0\u4EA4\uFF0C\u8BF7\u6309\u540C\u4E00 request-id \u56DE\u67E5");
  const row = saved.items.find((i) => i.id === change.id);
  return { ...info, revision: head.revision, committed: true, id: change.id, current: row ? summary(row) : "\u5DF2\u79FB\u51FA" };
}
run().then((result) => console.log(JSON.stringify(result))).catch((e) => {
  console.error(JSON.stringify({ error: e instanceof SyntaxError ? "JSON \u683C\u5F0F\u9519\u8BEF" : e.message }));
  process.exitCode = 1;
});
