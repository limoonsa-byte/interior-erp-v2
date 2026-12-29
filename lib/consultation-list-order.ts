/** A separate display order for the consultation list; other ERP lists retain their existing sorting. */
export type OrderedConsultation = { id: number; isImportant?: boolean; listOrder?: number | null };

export function sortConsultationList<T extends OrderedConsultation>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const priority = Number(Boolean(b.isImportant)) - Number(Boolean(a.isImportant));
    if (priority) return priority;
    // Unranked (including newly registered) records keep the original newest-first behavior at the top.
    const ar = a.listOrder ?? -1;
    const br = b.listOrder ?? -1;
    return ar - br || b.id - a.id;
  });
}

/** Move among visible rows (even with filters on), keeping other rows in their original slots. */
export function moveConsultationList<T extends OrderedConsultation>(
  items: readonly T[], visibleIds: readonly number[], sourceId: number, targetId: number
): number[] | null {
  const ordered = sortConsultationList(items);
  const source = ordered.find((item) => item.id === sourceId);
  const target = ordered.find((item) => item.id === targetId);
  if (!source || !target || sourceId === targetId || Boolean(source.isImportant) !== Boolean(target.isImportant)) return null;
  const visible = new Set(visibleIds);
  const movable = ordered.filter((item) => visible.has(item.id) && Boolean(item.isImportant) === Boolean(source.isImportant));
  const a = movable.findIndex((item) => item.id === sourceId);
  const b = movable.findIndex((item) => item.id === targetId);
  if (a === -1 || b === -1) return null;
  const [moved] = movable.splice(a, 1);
  movable.splice(b, 0, moved);
  let index = 0;
  return ordered.map((item) =>
    visible.has(item.id) && Boolean(item.isImportant) === Boolean(source.isImportant) ? movable[index++].id : item.id
  );
}

/** Validate that a submitted order contains every record exactly once, and doesn't cross the pin boundary. */
export function isValidConsultationOrder(items: readonly OrderedConsultation[], ids: readonly number[]): boolean {
  if (ids.length !== items.length || new Set(ids).size !== ids.length) return false;
  const byId = new Map(items.map((item) => [item.id, item]));
  let seenNormal = false;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) return false;
    if (!row.isImportant) seenNormal = true;
    else if (seenNormal) return false;
  }
  return true;
}

export function isOrderIdArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 10000 &&
    value.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0) &&
    new Set(value).size === value.length;
}
