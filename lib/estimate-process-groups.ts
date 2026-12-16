export type EstimateProcessFields = {
  processGroup?: string;
  processGroupId?: string;
};

export function estimateProcessKey(item: EstimateProcessFields): string {
  return item.processGroupId || `legacy:${item.processGroup ?? ""}`;
}

export function estimateProcessName(item: EstimateProcessFields): string {
  const name = item.processGroup ?? "";
  return name.startsWith("\u200B") ? "" : name;
}

export function estimateProcessOrder(items: EstimateProcessFields[], saved: string[] = []): string[] {
  // ID-bearing estimates are serialized in display order. Legacy estimates keep their stored name order.
  const visible = [...new Set(items.map(estimateProcessKey))];
  if (items.some((item) => item.processGroupId)) return visible;
  const legacyOrder = [...new Set(saved.map((name) => `legacy:${name}`))]
    .filter((key) => visible.includes(key));
  return [...legacyOrder, ...visible.filter((key) => !legacyOrder.includes(key))];
}

export function groupEstimateProcesses(items: EstimateProcessFields[], order: string[]) {
  const byKey = new Map<string, { key: string; name: string; indices: number[] }>();
  items.forEach((item, index) => {
    const key = estimateProcessKey(item);
    const group = byKey.get(key);
    if (group) group.indices.push(index);
    else byKey.set(key, { key, name: estimateProcessName(item), indices: [index] });
  });
  const sortedKeys = [...new Set([...order, ...byKey.keys()])];
  return sortedKeys.flatMap((key) => {
    const group = byKey.get(key);
    return group ? [group] : [];
  });
}

export function estimateProcessPayload<T extends EstimateProcessFields>(items: T[], order: string[]) {
  const groups = groupEstimateProcesses(items, order);
  return {
    items: groups.flatMap((group) => group.indices.map((index) => items[index])),
    // Older screens use names for labels and totals. Keep this JSON field backward compatible.
    processOrder: [...new Set(groups.map((group) => group.name).filter(Boolean))],
  };
}
