/**
 * Determine whether a MenuItem is a KOT (kitchen-prepared) item or Non-KOT (direct-sell/stock) item.
 * Priority:
 *   1. Explicit item-level override (`menuItem.isKOTEnabled === true | false`)
 *   2. Category Group (`menuItem.category.group.isKOTEnabled`)
 *   3. Category (`menuItem.category.isKOTEnabled`)
 */
export function isMenuItemKOT(item) {
  if (!item) return false;
  if (typeof item.isKOTEnabled === 'boolean') {
    return item.isKOTEnabled;
  }
  const cat = item.category;
  if (cat?.group && typeof cat.group.isKOTEnabled === 'boolean') {
    return cat.group.isKOTEnabled;
  }
  return Boolean(cat?.isKOTEnabled);
}
