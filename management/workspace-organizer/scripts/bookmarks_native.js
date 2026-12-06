/* 在已选配置文件的原生收藏夹管理页中调用。 */
async ({ action, snapshot, moves = [], folders = [], undo = [] }) => {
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
  const confirmed = [];
  const report = () => ({ snapshot: current, undo: confirmed });
  async function run(write) {
    if (!equal(await read(), current)) throw new Error("收藏夹在执行过程中发生变化");
    await write();
    current = await read();
  }

  if (action === "apply") {
    const aliases = new Map();
    for (const folder of folders) {
      const parent = nodes.get(folder.parent);
      if (!parent?.parentId || parent.url || parent.unmodifiable || !folder.title?.trim()
          || !folder.key || nodes.has(folder.key) || aliases.has(folder.key)) {
        throw new Error("新目录的名称、父目录或代号无效");
      }
      if (current.some((n) => n.parentId === folder.parent && !n.url && n.title === folder.title)
          || [...aliases.values()].some((f) => f.parent === folder.parent && f.title === folder.title)) {
        throw new Error("目标已有同名收藏夹，请使用已有目录");
      }
      aliases.set(folder.key, folder);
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
