import axios from 'axios';
import { isMenuItemKOT } from './kotHelper.js';

const DEFAULT_ERP_URL = process.env.ERP_URL || 'http://127.0.0.1:5000';
const DEFAULT_API_KEY = process.env.ERP_API_KEY || '';

/**
 * Helper to ensure ERP URL always includes /api/v1 prefix cleanly.
 */
function buildErpUrl(baseUrl, path) {
  let clean = String(baseUrl || '').replace(/\/+$/, '');
  if (!clean.includes('/api/v1')) {
    clean += '/api/v1';
  }
  return `${clean}/${String(path || '').replace(/^\/+/, '')}`;
}

/**
 * Resolve active ERP connection config from DB (`ErpSyncConfig`) first, falling back to env vars.
 */
async function resolveErpConfig(prisma) {
  try {
    const cfg = await prisma.erpSyncConfig.findFirst({ orderBy: { id: 'asc' } });
    if (cfg && cfg.baseUrl && cfg.apiKey) {
      return {
        restaurantId: cfg.restaurantId,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
      };
    }
  } catch (_) {}

  if (DEFAULT_ERP_URL && DEFAULT_API_KEY) {
    const rest = await prisma.restaurant.findFirst().catch(() => null);
    return {
      restaurantId: rest?.id || 1,
      baseUrl: DEFAULT_ERP_URL,
      apiKey: DEFAULT_API_KEY,
    };
  }
  return null;
}

/**
 * 1. Push Restaurant items (ALL valid Non-KOT bakery/store items + KOT items) into Bakery ERP.
 * Uses per-item `isKOTEnabled` override so items inside a single shared category are properly separated!
 */
export async function pushRestaurantItemsToErp(prisma, erpUrlOverride, apiKeyOverride) {
  try {
    const cfg = erpUrlOverride && apiKeyOverride
      ? { baseUrl: erpUrlOverride, apiKey: apiKeyOverride }
      : await resolveErpConfig(prisma);

    if (!cfg || !cfg.baseUrl || !cfg.apiKey) {
      return 0;
    }

    const items = await prisma.menuItem.findMany({
      where: { isDeleted: false },
      include: {
        category: { include: { group: true } },
        inventoryItem: true,
      },
    });

    if (!items || items.length === 0) return 0;

    const payloadItems = items
      .filter((m) => {
        const name = (m.name || '').trim();
        if (!name || name.startsWith('http:') || name.startsWith('https:')) {
          return false;
        }
        return true;
      })
      .map((m) => {
        const barcode = String(m.productQR || m.inventoryItem?.barcode || m.inventoryItem?.sku || '').trim();
        const isKot = isMenuItemKOT(m);

        let sellingPrice = Number(m.price || 0);
        if (sellingPrice > 999999 || isNaN(sellingPrice)) sellingPrice = 0;

        let costPrice = Number(m.inventoryItem?.costPerUnit || 0);
        if (costPrice > 999999 || isNaN(costPrice)) costPrice = 0;

        const stock = Number(m.inventoryItem?.currentStock || 0);

        return {
          id: String(m.id),
          name: m.name.substring(0, 140).trim(),
          barcode: barcode ? barcode.substring(0, 60) : '',
          sku: m.inventoryItem?.sku ? String(m.inventoryItem.sku).substring(0, 60) : (barcode ? barcode.substring(0, 60) : `MENU-${m.id}`),
          category_name: m.category?.name || 'General',
          is_kot_item: isKot,
          cost_price: costPrice,
          selling_price: sellingPrice,
          restaurant_stock: stock,
        };
      });

    const url = buildErpUrl(cfg.baseUrl, '/store/sync-restaurant-catalog');
    let totalUpserted = 0;

    for (let i = 0; i < payloadItems.length; i += 100) {
      const chunk = payloadItems.slice(i, i + 100);
      const res = await axios.post(
        url,
        {
          items: chunk,
          replace: false, // never accidentally wipe ERP products!
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': cfg.apiKey,
          },
          timeout: 20000,
        }
      );
      totalUpserted += res.data?.data?.upserted_count || chunk.length;
    }

    console.info(`[ErpAutoSync] Pushed ${totalUpserted} items to ERP (${cfg.baseUrl}).`);
    return totalUpserted;
  } catch (err) {
    console.warn('[ErpAutoSync] Push to ERP failed:', err.message);
    return 0;
  }
}

/**
 * 2. Pull pending Bakery ERP Dispatches (including Daily Bake / BOQ stock!) into Restaurant POS
 * Matches existing MenuItem/InventoryItem by barcode, SKU, or name — NO unwanted duplicates!
 */
export async function pullErpDispatchesToRestaurant(prisma, erpUrlOverride, apiKeyOverride) {
  try {
    const cfg = erpUrlOverride && apiKeyOverride
      ? { baseUrl: erpUrlOverride, apiKey: apiKeyOverride }
      : await resolveErpConfig(prisma);

    if (!cfg || !cfg.baseUrl || !cfg.apiKey) return 0;

    const rest = cfg.restaurantId
      ? await prisma.restaurant.findUnique({ where: { id: cfg.restaurantId } })
      : await prisma.restaurant.findFirst();
    if (!rest) return 0;

    const url = buildErpUrl(cfg.baseUrl, '/store/dispatches?status=dispatched');
    const res = await axios.get(url, {
      headers: { 'X-API-Key': cfg.apiKey },
      timeout: 10000,
    });

    const dispatches = res.data?.data || [];
    if (!Array.isArray(dispatches) || dispatches.length === 0) return 0;

    let appliedCount = 0;

    for (const d of dispatches) {
      const dispatchId = d.id;
      const alreadyApplied = await prisma.erpAppliedDispatch.findUnique({
        where: { restaurantId_dispatchId: { restaurantId: rest.id, dispatchId } },
      });
      if (alreadyApplied) continue;

      const lines = d.receivable_lines || d.items || [];
      if (lines.length === 0) continue;

      await prisma.$transaction(async (tx) => {
        const doubleCheck = await tx.erpAppliedDispatch.findUnique({
          where: { restaurantId_dispatchId: { restaurantId: rest.id, dispatchId } },
        });
        if (doubleCheck) return;

        let defaultInvCat = await tx.inventoryItemCategory.findFirst({ where: { restaurantId: rest.id, name: 'Bakery Stock' } });
        if (!defaultInvCat) {
          defaultInvCat = await tx.inventoryItemCategory.create({ data: { restaurantId: rest.id, name: 'Bakery Stock' } });
        }
        let defaultUnit = await tx.inventoryUnit.findFirst({ where: { restaurantId: rest.id, symbol: 'pc' } });
        if (!defaultUnit) {
          defaultUnit = await tx.inventoryUnit.create({ data: { restaurantId: rest.id, name: 'Piece', symbol: 'pc' } });
        }
        let defaultMenu = await tx.menu.findFirst({ where: { restaurantId: rest.id } });
        if (!defaultMenu) {
          defaultMenu = await tx.menu.create({ data: { restaurantId: rest.id, name: 'General Menu', isActive: true, sortOrder: 1 } });
        }
        let bakeryMenuCat = await tx.itemCategory.findFirst({ where: { restaurantId: rest.id, name: { contains: 'Bakery' } } });
        if (!bakeryMenuCat) {
          bakeryMenuCat = await tx.itemCategory.create({ data: { restaurantId: rest.id, name: 'Bakery Counter', isKOTEnabled: false } });
        }

        for (const line of lines) {
          const sku = line.sku ? String(line.sku).trim() : '';
          const name = String(line.product_name || `Product ${line.product_id}`).trim();
          const qty = Number(line.qty || 0);
          const sellingPrice = Number(line.selling_price || 0);
          if (qty <= 0) continue;

          // Match existing MenuItem first (by barcode, SKU, or name)
          const existingMenu = await tx.menuItem.findFirst({
            where: {
              restaurantId: rest.id,
              isDeleted: false,
              OR: [
                ...(sku ? [{ productQR: sku }] : []),
                { name },
              ],
            },
            include: { inventoryItem: true },
          });

          let invItem = existingMenu?.inventoryItem || null;
          if (!invItem && sku) {
            invItem = await tx.inventoryItem.findFirst({
              where: { restaurantId: rest.id, OR: [{ sku }, { barcode: sku }] },
            });
          }
          if (!invItem) {
            invItem = await tx.inventoryItem.findFirst({
              where: { restaurantId: rest.id, name },
            });
          }

          if (invItem) {
            invItem = await tx.inventoryItem.update({
              where: { id: invItem.id },
              data: { currentStock: { increment: qty } },
            });
          } else {
            invItem = await tx.inventoryItem.create({
              data: {
                restaurantId: rest.id,
                categoryId: defaultInvCat.id,
                unitId: defaultUnit.id,
                name,
                sku: sku || undefined,
                barcode: sku || undefined,
                currentStock: qty,
                costPerUnit: sellingPrice,
                thresholdQty: 5,
              },
            });
          }

          if (existingMenu) {
            if (!existingMenu.inventoryItemId) {
              await tx.menuItem.update({
                where: { id: existingMenu.id },
                data: { inventoryItemId: invItem.id, isKOTEnabled: existingMenu.isKOTEnabled ?? false },
              });
            }
          } else {
            await tx.menuItem.create({
              data: {
                restaurantId: rest.id,
                menuId: defaultMenu.id,
                categoryId: bakeryMenuCat.id,
                inventoryItemId: invItem.id,
                name,
                price: sellingPrice > 0 ? sellingPrice : 10,
                productQR: sku || undefined,
                salesUnit: 'pc',
                isKOTEnabled: false,
                isAvailable: true,
                isDeleted: false,
              },
            });
          }

          await tx.inventoryMovement.create({
            data: {
              restaurantId: rest.id,
              itemId: invItem.id,
              type: 'stock_in',
              quantity: qty,
              note: `ERP Daily Bake / Dispatch: ${d.dispatch_ref || dispatchId}`,
            },
          });
        }

        await tx.erpAppliedDispatch.create({
          data: {
            restaurantId: rest.id,
            dispatchId,
            dispatchRef: d.dispatch_ref || String(dispatchId),
          },
        });
      });

      appliedCount++;

      // Acknowledge receipt in ERP
      try {
        const rxUrl = buildErpUrl(cfg.baseUrl, `/store/dispatches/${dispatchId}/receive`);
        await axios.post(rxUrl, {}, { headers: { 'X-API-Key': cfg.apiKey }, timeout: 10000 });
      } catch (ackErr) {
        console.warn(`[ErpAutoSync] Ack dispatch ${dispatchId} failed:`, ackErr.message);
      }
    }

    if (appliedCount > 0) {
      console.info(`[ErpAutoSync] Applied ${appliedCount} ERP dispatch(es) to POS stock.`);
    }
    return appliedCount;
  } catch (err) {
    console.warn('[ErpAutoSync] Pull dispatches from ERP failed:', err.message);
    return 0;
  }
}

/**
 * 3. Pull Bakery ERP finished products into Restaurant POS menu (keeps prices/items connected)
 */
export async function pullErpProductsToRestaurant(prisma, erpUrlOverride, apiKeyOverride) {
  try {
    const cfg = erpUrlOverride && apiKeyOverride
      ? { baseUrl: erpUrlOverride, apiKey: apiKeyOverride }
      : await resolveErpConfig(prisma);

    if (!cfg || !cfg.baseUrl || !cfg.apiKey) return 0;

    const url = buildErpUrl(cfg.baseUrl, '/store/products?include_zero_stock=1');
    const res = await axios.get(url, {
      headers: { 'X-API-Key': cfg.apiKey },
      timeout: 10000,
    });

    const products = res.data?.data?.products || [];
    if (!Array.isArray(products) || products.length === 0) return 0;

    const rest = cfg.restaurantId
      ? await prisma.restaurant.findUnique({ where: { id: cfg.restaurantId } })
      : await prisma.restaurant.findFirst();
    if (!rest) return 0;

    let bakeryCategory = await prisma.itemCategory.findFirst({
      where: { restaurantId: rest.id, name: { contains: 'Bakery' } },
    });
    if (!bakeryCategory) {
      bakeryCategory = await prisma.itemCategory.create({
        data: { restaurantId: rest.id, name: 'Bakery Counter', isKOTEnabled: false },
      });
    }
    let defaultMenu = await prisma.menu.findFirst({ where: { restaurantId: rest.id } });
    if (!defaultMenu) {
      defaultMenu = await prisma.menu.create({
        data: { restaurantId: rest.id, name: 'General Menu', isActive: true, sortOrder: 1 },
      });
    }

    let importedCount = 0;
    for (const p of products) {
      const barcode = (p.sku || p.barcode || '').trim();
      const existing = await prisma.menuItem.findFirst({
        where: {
          restaurantId: rest.id,
          isDeleted: false,
          OR: [
            { name: p.name },
            ...(barcode ? [{ productQR: barcode }] : []),
          ],
        },
      });

      if (!existing) {
        await prisma.menuItem.create({
          data: {
            restaurantId: rest.id,
            menuId: defaultMenu.id,
            categoryId: bakeryCategory.id,
            name: p.name,
            description: 'Bakery Fresh Product',
            price: Number(p.selling_price || 0),
            productQR: barcode || undefined,
            isKOTEnabled: false,
            salesUnit: 'pc',
            isAvailable: true,
            isDeleted: false,
          },
        });
        importedCount++;
      }
    }

    if (importedCount > 0) {
      console.info(`[ErpAutoSync] Imported ${importedCount} new Bakery ERP products into Restaurant POS.`);
    }
    return importedCount;
  } catch (err) {
    console.warn('[ErpAutoSync] Pull products from ERP failed:', err.message);
    return 0;
  }
}

/**
 * 4. Notify Bakery ERP when items are sold in POS so ERP stock auto-deducts!
 * Non-blocking best-effort call — never slows down or breaks billing.
 */
export async function notifyErpSale(prisma, items, reference = '') {
  try {
    if (!Array.isArray(items) || items.length === 0) return;
    const cfg = await resolveErpConfig(prisma);
    if (!cfg || !cfg.baseUrl || !cfg.apiKey) return;

    const url = buildErpUrl(cfg.baseUrl, '/store/record-sale');
    await axios.post(
      url,
      { reference, items },
      {
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': cfg.apiKey,
        },
        timeout: 6000,
      }
    );
  } catch (err) {
    console.warn('[ErpAutoSync] Sale stock deduction sync skipped:', err.message);
  }
}

/**
 * 5. Start Background Auto-Sync Worker
 */
export function startErpAutoSyncWorker(app) {
  const prisma = app.prisma;
  if (!prisma) return;

  const runTwoWaySync = async () => {
    await pullErpDispatchesToRestaurant(prisma);
    await pullErpProductsToRestaurant(prisma);
    await pushRestaurantItemsToErp(prisma);
  };

  setTimeout(runTwoWaySync, 4000);
  const interval = setInterval(runTwoWaySync, 20000);
  interval.unref();

  console.info('[ErpAutoSync] Two-way background sync active (dispatches + products + sale deductions).');
}
