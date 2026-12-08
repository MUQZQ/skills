/* 在已选配置文件的原生收藏夹管理页中调用。 */
async ({ action, snapshot, moves = [], folders = [], renames = [], undo = [] }) => {
  const page = location.origin;
  if (!["chrome://bookmarks", "edge://favorites", "chrome://favorites"].includes(page)) {
    throw new Error("需要选定配置文件的原生收藏夹管理页");
  }
  const api = globalThis.chrome?.bookmarks;
  if (!api?.getTree) throw new Error("当前管理页缺少书签接口");

  function flatten(nodes) {
    const result = [];
    for (const node of nodes) {
      const { id, parentId, index, title, url, unmodifiable } = node;
      // 保留用户数据与排序字段，忽略浏览器内部的访问时间。
      result.push({
        id, parentId: parentId ?? null, index: index ?? null, title,
        url: url ?? null, unmodifiable: unmodifiable ?? null,
      });
      if (node.children) result.push(...flatten(node.children));
    }
    return result;
  }

  const read = async () => flatten(await api.getTree());
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let current = await read();
  if (action === "inspect") return current;
  if (!equal(current, snapshot)) throw new Error("收藏夹与预览的快照不一致");

  const nodes = new Map(current.map((node) => [node.id, node]));
  function folderConflict(claims, parentId, title, exceptId) {
    const prefix = title.match(/^[0-9]{4}(?=[^0-9])/)?.[0];
    return claims.some((node) => node.id !== exceptId && node.parentId === parentId && !node.url
      && (node.title.toLowerCase() === title.toLowerCase()
        || (prefix && node.title.match(/^[0-9]{4}(?=[^0-9])/)?.[0] === prefix)));
  }
  const confirmed = [];
  const report = () => ({ snapshot: current, undo: confirmed });
  async function run(write) {
    if (!equal(await read(), current)) throw new Error("收藏夹在执行过程中发生变化");
    await write();
    current = await read();
  }

  if (action === "apply") {
    const claims = [...current];
    const renamed = new Set();
    for (const change of renames) {
      const node = nodes.get(change.id);
      const parent = nodes.get(node?.parentId);
      if (!node || node.url || node.unmodifiable || !parent?.parentId || parent.unmodifiable
          || node.title !== change.before || typeof change.title !== "string"
          || !change.title.trim() || renamed.has(change.id)) {
        throw new Error("待改名目录、原名称或新名称无效");
      }
      if (folderConflict(claims, node.parentId, change.title, node.id)) {
        throw new Error("目标存在同名收藏夹或重复编号");
      }
      renamed.add(node.id);
      claims.push({ id: node.id, parentId: node.parentId, title: change.title });
    }
    const aliases = new Map();
    for (const folder of folders) {
      const parent = nodes.get(folder.parent);
      if (!parent?.parentId || parent.url || parent.unmodifiable || typeof folder.title !== "string" || !folder.title.trim()
          || !folder.key || nodes.has(folder.key) || aliases.has(folder.key)) {
        throw new Error("新目录的名称、父目录或代号无效");
      }
      if (folderConflict(claims, folder.parent, folder.title, null)) {
        throw new Error("目标存在同名收藏夹或重复编号");
      }
      aliases.set(folder.key, folder);
      claims.push({ id: folder.key, parentId: folder.parent, title: folder.title });
    }
    const processed = new Set();
    for (const move of moves) {
      const node = nodes.get(move.id);
      const target = nodes.get(move.parent);
      const hasTarget = (target?.parentId && !target.url && !target.unmodifiable)
        || aliases.has(move.parent);
      if (!node?.url || node.unmodifiable || !hasTarget || processed.has(move.id)) {
        throw new Error("书签、目标文件夹或重复移动项无效");
      }
      processed.add(move.id);
    }

    const created = new Map();
    try {
      for (const change of renames) {
        if (change.before === change.title) continue;
        await run(async () => {
          await api.update(change.id, { title: change.title });
          confirmed.push({ kind: "rename", id: change.id, parent: nodes.get(change.id).parentId,
            before: change.before, after: change.title });
        });
      }
      for (const folder of folders) {
        await run(async () => {
          const item = await api.create({ parentId: folder.parent, title: folder.title });
          created.set(folder.key, item.id);
          confirmed.push({ kind: "folder", id: item.id, parent: item.parentId });
        });
      }
      for (const move of moves) {
        const target = created.get(move.parent) ?? move.parent;
        const node = current.find((item) => item.id === move.id);
        if (node.parentId === target) continue;
        await run(async () => {
          await api.move(move.id, { parentId: target });
          confirmed.push({ kind: "move", id: move.id, parent: node.parentId, index: node.index });
        });
      }
    } catch (error) {
      return { ...report(), error: String(error) };
    }
    return report();
  }

  if (action === "undo") {
    const remaining = [...undo];
    try {
      while (remaining.length) {
        const operation = remaining.at(-1);
        await run(async () => {
          if (operation.kind === "move") {
            const node = current.find(({ id }) => id === operation.id);
            const parent = current.find(({ id }) => id === operation.parent);
            if (!node?.url || node.unmodifiable || !parent?.parentId || parent.url
                || parent.unmodifiable || !Number.isInteger(operation.index)) {
              throw new Error("撤销指向无效书签或目录");
            }
            await api.move(operation.id, { parentId: operation.parent, index: operation.index });
          } else if (operation.kind === "rename") {
            const folder = current.find(({ id }) => id === operation.id);
            const parent = nodes.get(operation.parent);
            if (!folder || folder.parentId !== operation.parent || folder.title !== operation.after
                || folder.url || folder.unmodifiable || !parent?.parentId || parent.unmodifiable
                || typeof operation.before !== "string" || !operation.before.trim()
                || folderConflict(current, folder.parentId, operation.before, folder.id)) {
              throw new Error("已改名目录发生变化，或原名称和编号被占用");
            }
            await api.update(operation.id, { title: operation.before });
          } else if (operation.kind === "folder") {
            const folder = current.find(({ id }) => id === operation.id);
            if (folder?.parentId !== operation.parent || folder.url || folder.unmodifiable
                || current.some((node) => node.parentId === operation.id)) {
              throw new Error("新建目录状态已变化");
            }
            await api.remove(operation.id);
          } else {
            throw new Error("未知的撤销记录");
          }
          remaining.pop();
        });
      }
    } catch (error) {
      return { snapshot: current, undo: remaining, error: String(error) };
    }
    return { snapshot: current, undo: [] };
  }
  throw new Error("未知的收藏夹操作");
}
