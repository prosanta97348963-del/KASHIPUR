import { supabase, isSupabaseReady } from '../lib/supabase';
import {
  Product,
  SalesBoy,
  SalesBoyPublic,
  Order,
  OrderItem,
  SubmitOrderResult,
  CompanySettings,
} from '../types';
import { DEFAULT_PRODUCTS, DEFAULT_SALES_BOYS, StorageService } from '../utils/storage';
import { validateAndCalculateOrder } from '../utils/orderValidation';
import { SUPABASE_SECURITY_MIGRATION_SQL } from './supabaseSchema';

export { SUPABASE_SECURITY_MIGRATION_SQL };
export const SUPABASE_SQL_SCHEMA = SUPABASE_SECURITY_MIGRATION_SQL;

let activeSyncPromise: Promise<{ synced: number; failed: number }> | null = null;

function isRpcMissingError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return (
    error.code === '42883' ||
    error.code === 'PGRST202' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

function isNetworkOrOfflineError(err: any): boolean {
  const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || '');
  return (
    isBrowserOffline ||
    code === 'SUPABASE_NOT_CONFIGURED' ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch') ||
    msg.includes('not configured')
  );
}

export const SupabaseService = {
  /**
   * Tests connection to Supabase and verifies table schema
   */
  async testConnection(): Promise<{ success: boolean; message: string; tablesExist: boolean }> {
    if (!isSupabaseReady()) {
      return {
        success: false,
        tablesExist: false,
        message: 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY or connect via Settings.',
      };
    }
    try {
      const { error } = await supabase.from('products').select('id').limit(1);
      if (error) {
        if (error.code === '42P01') {
          return {
            success: true,
            tablesExist: false,
            message: 'Connected to Supabase! Tables need to be created using the SQL script.',
          };
        }
        return {
          success: false,
          tablesExist: false,
          message: `Connection error: ${error.message} (Code: ${error.code})`,
        };
      }
      return {
        success: true,
        tablesExist: true,
        message: 'Successfully connected to Supabase and database tables are verified!',
      };
    } catch (err: any) {
      return {
        success: false,
        tablesExist: false,
        message: err.message || 'Network error connecting to Supabase',
      };
    }
  },

  /**
   * Fetches active products from Supabase (RLS restricts anon to active products)
   */
  async getProducts(): Promise<Product[] | null> {
    if (!isSupabaseReady()) return null;
    try {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, code, price, category, active')
        .eq('active', true)
        .order('name', { ascending: true });
      if (error || !data) {
        if (error) console.warn('Supabase getProducts error:', error);
        return null;
      }
      return data.map((row: any) => ({
        id: row.id,
        name: row.name,
        code: row.code,
        price: Number(row.price),
        category: row.category || 'General',
        active: Boolean(row.active),
      }));
    } catch (e) {
      console.warn('Supabase fetch products failed:', e);
      return null;
    }
  },

  /**
   * Fetches public company settings (company_name, whatsapp_number, currency) without admin_pin
   */
  async getPublicSettings(): Promise<Partial<CompanySettings> | null> {
    if (!isSupabaseReady()) return null;
    try {
      const { data, error } = await supabase.rpc('get_public_company_settings');
      if (!error && data) {
        return {
          companyName: data.company_name,
          whatsappNumber: data.whatsapp_number,
          currency: data.currency || '₹',
        };
      }
      const { data: row, error: selErr } = await supabase
        .from('company_settings')
        .select('company_name, whatsapp_number, currency')
        .eq('id', 'default')
        .maybeSingle();
      if (selErr || !row) return null;
      return {
        companyName: row.company_name,
        whatsappNumber: row.whatsapp_number,
        currency: row.currency || '₹',
      };
    } catch {
      return null;
    }
  },

  /**
   * Fetches active sales staff via SECURITY DEFINER RPC without exposing any PINs
   */
  async getPublicSalesBoys(): Promise<SalesBoyPublic[] | null> {
    if (!isSupabaseReady()) return null;
    try {
      const { data, error } = await supabase.rpc('get_active_salesmen');
      if (error || !Array.isArray(data)) return null;
      return data.map((row: any) => ({
        id: row.id,
        name: row.name,
        mobile: row.mobile,
        active: Boolean(row.active),
      }));
    } catch (e) {
      console.warn('Supabase getPublicSalesBoys error:', e);
      return null;
    }
  },

  /**
   * Fetches all sales staff for Admin view via admin PIN RPC (never returns PINs)
   */
  async adminListSalesBoys(adminPin: string): Promise<SalesBoyPublic[] | null> {
    if (!isSupabaseReady() || !adminPin) return null;
    try {
      const { data, error } = await supabase.rpc('admin_list_sales_boys', {
        p_admin_pin: adminPin,
      });
      if (error || !data?.success || !Array.isArray(data.salesmen)) return null;
      return data.salesmen.map((row: any) => ({
        id: row.id,
        name: row.name,
        mobile: row.mobile,
        active: Boolean(row.active),
      }));
    } catch {
      return null;
    }
  },

  /**
   * Verifies Admin PIN through SECURITY DEFINER RPC (with rate-limiting & bcrypt check)
   */
  async verifyAdminPin(
    pin: string,
    localFallbackPin?: string
  ): Promise<{ success: boolean; message?: string; locked?: boolean }> {
    const cleanPin = pin.trim();
    if (!cleanPin) {
      return { success: false, message: 'Admin PIN is required.' };
    }

    if (isSupabaseReady()) {
      try {
        const { data, error } = await supabase.rpc('verify_admin_pin', {
          p_admin_pin: cleanPin,
        });

        if (!error && data) {
          return {
            success: Boolean(data.success),
            message: data.message,
            locked: Boolean(data.locked),
          };
        }

        if (error && !isRpcMissingError(error) && !isNetworkOrOfflineError(error)) {
          return { success: false, message: error.message };
        }
      } catch (err: any) {
        if (!isNetworkOrOfflineError(err)) {
          return { success: false, message: err?.message || 'Verification failed' };
        }
      }
    }

    const expected = (localFallbackPin || '9999').trim();
    if (cleanPin === expected) {
      return { success: true };
    }
    return { success: false, message: 'Access Denied: Incorrect Admin PIN.' };
  },

  /**
   * Verifies salesman credentials securely through SECURITY DEFINER RPC
   */
  async verifySalesmanLogin(
    mobile: string,
    pin: string,
    localSalesBoys: SalesBoy[]
  ): Promise<{ success: boolean; salesman?: SalesBoy; message?: string; locked?: boolean }> {
    const cleanMobile = mobile.trim();
    const cleanPin = pin.trim();

    if (isSupabaseReady()) {
      try {
        const { data, error } = await supabase.rpc('verify_salesman_login', {
          p_mobile: cleanMobile,
          p_pin: cleanPin,
        });

        if (!error && data) {
          if (data.success && data.salesman) {
            return {
              success: true,
              salesman: {
                id: data.salesman.id,
                name: data.salesman.name,
                mobile: data.salesman.mobile,
                active: Boolean(data.salesman.active),
              },
            };
          }
          return {
            success: false,
            locked: Boolean(data.locked),
            message: data.message || 'Invalid Mobile Number or PIN',
          };
        }

        if (error && !isRpcMissingError(error) && !isNetworkOrOfflineError(error)) {
          return { success: false, message: error.message };
        }
      } catch (rpcErr) {
        if (!isNetworkOrOfflineError(rpcErr)) {
          console.warn('Supabase RPC verify_salesman_login failed:', rpcErr);
        }
      }
    }

    // Offline / local fallback when Supabase is unconfigured or offline
    const matched = localSalesBoys.find(
      (sb) => sb.mobile.trim() === cleanMobile && (sb.pin || '').trim() === cleanPin
    );

    if (!matched) {
      return { success: false, message: 'Invalid Mobile Number or PIN. Please try again.' };
    }

    if (!matched.active) {
      return {
        success: false,
        message: 'This salesman account has been deactivated. Please contact your manager.',
      };
    }

    return {
      success: true,
      salesman: {
        id: matched.id,
        name: matched.name,
        mobile: matched.mobile,
        active: matched.active,
      },
    };
  },

  /**
   * Admin RPC: Upserts a product (requires verified admin PIN)
   */
  async upsertProduct(product: Product, adminPin: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required for cloud sync.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_upsert_product', {
        p_admin_pin: adminPin,
        p_product: {
          id: product.id,
          name: product.name,
          code: product.code,
          price: product.price,
          category: product.category,
          active: product.active,
        },
      });
      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.message || 'Admin authorization failed' };
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || 'Network error' };
    }
  },

  /**
   * Admin RPC: Deletes a product (requires verified admin PIN)
   */
  async deleteProduct(id: string, adminPin: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_delete_product', {
        p_admin_pin: adminPin,
        p_product_id: id,
      });
      if (error) return { success: false, error: error.message };
      return { success: Boolean(data?.success), error: data?.message };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Admin RPC: Upserts a salesman (PIN is hashed server-side with pgcrypto)
   */
  async upsertSalesBoy(boy: SalesBoy, adminPin: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_upsert_sales_boy', {
        p_admin_pin: adminPin,
        p_sales_boy: {
          id: boy.id,
          name: boy.name,
          mobile: boy.mobile,
          pin: boy.pin || '',
          active: boy.active,
        },
      });
      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.message || 'Failed to save salesman' };
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Admin RPC: Deletes a salesman (requires verified admin PIN)
   */
  async deleteSalesBoy(id: string, adminPin: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_delete_sales_boy', {
        p_admin_pin: adminPin,
        p_sales_boy_id: id,
      });
      if (error) return { success: false, error: error.message };
      return { success: Boolean(data?.success), error: data?.message };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Admin RPC: Updates company settings & optionally changes admin PIN
   */
  async updateCompanySettings(
    settings: Pick<CompanySettings, 'companyName' | 'whatsappNumber' | 'currency'>,
    adminPin: string,
    newAdminPin?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_update_company_settings', {
        p_admin_pin: adminPin,
        p_settings: {
          company_name: settings.companyName,
          whatsapp_number: settings.whatsappNumber,
          currency: settings.currency,
          new_admin_pin: newAdminPin || '',
        },
      });
      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.message || 'Failed to update settings' };
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Fetches orders along with their order items
   */
  async getOrders(): Promise<Order[] | null> {
    if (!isSupabaseReady()) return null;
    try {
      const { data: orderRows, error: orderErr } = await supabase
        .from('orders')
        .select('*')
        .order('timestamp', { ascending: false });

      if (orderErr || !orderRows) return null;

      const { data: itemRows, error: itemErr } = await supabase.from('order_items').select('*');
      const itemsMap: Record<string, OrderItem[]> = {};

      if (!itemErr && itemRows) {
        itemRows.forEach((row: any) => {
          if (!itemsMap[row.order_id]) itemsMap[row.order_id] = [];
          itemsMap[row.order_id].push({
            productId: row.product_id,
            productName: row.product_name,
            productCode: row.product_code,
            quantity: Number(row.quantity),
            price: Number(row.price),
            amount: Number(row.amount),
          });
        });
      }

      return orderRows.map((row: any) => ({
        id: row.id,
        orderId: row.order_id,
        idempotencyKey: row.idempotency_key || `cloud_${row.id}`,
        shopName: row.shop_name,
        shopPhone: row.shop_phone,
        shopAddress: row.shop_address,
        salesBoyId: row.sales_boy_id,
        salesBoyName: row.sales_boy_name,
        orderDate: row.order_date,
        orderTime: row.order_time,
        timestamp: Number(row.timestamp),
        totalItems: Number(row.total_items),
        totalQuantity: Number(row.total_quantity),
        grandTotal: Number(row.grand_total),
        status: row.status as Order['status'],
        syncStatus: 'synced',
        items: itemsMap[row.id] || [],
      }));
    } catch (e) {
      console.warn('Supabase getOrders exception:', e);
      return null;
    }
  },

  /**
   * Submits an order and all its items to Supabase atomically.
   * Uses RPC submit_sales_order with fallback to verified insert if RPC is not deployed.
   */
  async submitOrder(order: Order, catalog: Product[]): Promise<SubmitOrderResult> {
    // 1. Validate inputs locally first
    const validation = validateAndCalculateOrder(
      order.items.reduce((acc, item) => {
        acc[item.productId] = item.quantity;
        return acc;
      }, {} as Record<string, number>),
      catalog
    );

    if (!validation.isValid) {
      return {
        success: false,
        order,
        syncStatus: 'failed',
        error: validation.errors.join('; '),
      };
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const errText = 'Network offline. Order queued locally and will sync when internet returns.';
      return {
        success: false,
        order: { ...order, syncStatus: 'pending', lastSyncError: errText },
        syncStatus: 'pending',
        error: errText,
      };
    }

    if (!isSupabaseReady()) {
      const errText = 'Supabase is not configured. Order saved locally in pending sync queue.';
      return {
        success: false,
        order: { ...order, syncStatus: 'pending', lastSyncError: errText },
        syncStatus: 'pending',
        error: errText,
      };
    }

    const cleanIdempotencyKey = (order.idempotencyKey || '').trim() || null;

    const payload = {
      id: order.id,
      order_id: order.orderId,
      idempotency_key: cleanIdempotencyKey,
      shop_name: order.shopName.trim(),
      shop_phone: order.shopPhone.trim(),
      shop_address: order.shopAddress.trim(),
      sales_boy_id: order.salesBoyId || null,
      sales_boy_name: order.salesBoyName.trim(),
      order_date: order.orderDate,
      order_time: order.orderTime,
      timestamp: order.timestamp,
      total_items: validation.validatedItems.length,
      total_quantity: validation.totalQuantity,
      grand_total: validation.grandTotal,
      status: order.status,
      items: validation.validatedItems.map((it) => ({
        product_id: it.productId,
        product_name: it.productName,
        product_code: it.productCode,
        quantity: it.quantity,
        price: it.price,
        amount: it.amount,
      })),
    };

    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc('submit_sales_order', {
        p_order: payload,
      });

      if (!rpcError && rpcData && rpcData.success) {
        const confirmedOrder: Order = {
          ...order,
          orderId: rpcData.order_id || order.orderId,
          grandTotal: Number(rpcData.grand_total) || validation.grandTotal,
          totalQuantity: Number(rpcData.total_quantity) || validation.totalQuantity,
          totalItems: Number(rpcData.total_items) || validation.validatedItems.length,
          items: validation.validatedItems,
          syncStatus: 'synced',
          lastSyncError: undefined,
        };

        return {
          success: true,
          order: confirmedOrder,
          syncStatus: 'synced',
          isDuplicate: Boolean(rpcData.is_duplicate),
          message: rpcData.message || 'Order confirmed and saved to cloud!',
        };
      }

      if (rpcError && isRpcMissingError(rpcError)) {
        console.warn('submit_sales_order RPC not created in Supabase yet. Using direct verified insert fallback.');
        return await this.fallbackDirectOrderInsert(
          order,
          validation.validatedItems,
          validation.totalQuantity,
          validation.grandTotal
        );
      }

      if (rpcError && isNetworkOrOfflineError(rpcError)) {
        const errText = 'Network offline. Order queued locally and will sync when internet returns.';
        return {
          success: false,
          order: { ...order, syncStatus: 'pending', lastSyncError: errText },
          syncStatus: 'pending',
          error: errText,
        };
      }

      const errorMsg = rpcError ? rpcError.message : 'Unknown server error';
      return {
        success: false,
        order: { ...order, syncStatus: 'failed', lastSyncError: errorMsg },
        syncStatus: 'failed',
        error: errorMsg,
      };
    } catch (err: any) {
      const offline = isNetworkOrOfflineError(err);
      const errText = offline
        ? 'Network offline. Order queued locally and will sync when internet returns.'
        : err.message || 'Error communicating with Supabase database';

      return {
        success: false,
        order: { ...order, syncStatus: offline ? 'pending' : 'failed', lastSyncError: errText },
        syncStatus: offline ? 'pending' : 'failed',
        error: errText,
      };
    }
  },

  /**
   * Fallback direct verified insert if the RPC function hasn't been executed in Supabase yet.
   */
  async fallbackDirectOrderInsert(
    order: Order,
    validatedItems: OrderItem[],
    totalQuantity: number,
    grandTotal: number
  ): Promise<SubmitOrderResult> {
    try {
      const cleanIdempotencyKey = (order.idempotencyKey || '').trim() || null;

      if (cleanIdempotencyKey) {
        const { data: existing } = await supabase
          .from('orders')
          .select('id, order_id')
          .eq('idempotency_key', cleanIdempotencyKey)
          .maybeSingle();

        if (existing) {
          return {
            success: true,
            order: { ...order, orderId: existing.order_id, syncStatus: 'synced' },
            syncStatus: 'synced',
            isDuplicate: true,
            message: 'Order already saved (Idempotent)',
          };
        }
      }

      const { error: orderError } = await supabase.from('orders').insert({
        id: order.id,
        order_id: order.orderId,
        idempotency_key: cleanIdempotencyKey,
        shop_name: order.shopName,
        shop_phone: order.shopPhone,
        shop_address: order.shopAddress,
        sales_boy_id: order.salesBoyId || null,
        sales_boy_name: order.salesBoyName,
        order_date: order.orderDate,
        order_time: order.orderTime,
        timestamp: order.timestamp,
        total_items: validatedItems.length,
        total_quantity: totalQuantity,
        grand_total: grandTotal,
        status: order.status,
        sync_status: 'synced',
      });

      if (orderError) {
        throw new Error(`Order header insert failed: ${orderError.message}`);
      }

      const itemInserts = validatedItems.map((item, idx) => ({
        id: `${order.id}-item-${idx}`,
        order_id: order.id,
        product_id: item.productId,
        product_name: item.productName,
        product_code: item.productCode,
        quantity: item.quantity,
        price: item.price,
        amount: item.amount,
      }));

      const { error: itemsError } = await supabase.from('order_items').insert(itemInserts);
      if (itemsError) {
        throw new Error(`Order items insert failed: ${itemsError.message}`);
      }

      return {
        success: true,
        order: { ...order, items: validatedItems, totalQuantity, grandTotal, syncStatus: 'synced' },
        syncStatus: 'synced',
        message: 'Order and items saved successfully to Supabase!',
      };
    } catch (err: any) {
      return {
        success: false,
        order: { ...order, syncStatus: 'failed', lastSyncError: err.message },
        syncStatus: 'failed',
        error: err.message,
      };
    }
  },

  /**
   * Synchronizes all pending local offline orders with Supabase.
   * Deduplicates concurrent calls so online-event + startup sync never race.
   */
  async syncPendingOrders(catalog: Product[]): Promise<{ synced: number; failed: number }> {
    if (activeSyncPromise) {
      return activeSyncPromise;
    }

    activeSyncPromise = (async () => {
      if (!isSupabaseReady()) return { synced: 0, failed: 0 };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { synced: 0, failed: 0 };
      }

      const pending = StorageService.getPendingOrders();
      if (pending.length === 0) return { synced: 0, failed: 0 };

      let syncedCount = 0;
      let failedCount = 0;

      for (const order of pending) {
        try {
          const res = await this.submitOrder(order, catalog);
          if (res.success && res.syncStatus === 'synced') {
            StorageService.markOrderSynced(order.idempotencyKey, res.order.orderId);
            syncedCount++;
          } else {
            StorageService.markOrderFailed(order.idempotencyKey, res.error || 'Sync retry failed');
            failedCount++;
          }
        } catch (err: any) {
          StorageService.markOrderFailed(order.idempotencyKey, err.message || 'Sync network error');
          failedCount++;
        }
      }

      return { synced: syncedCount, failed: failedCount };
    })();

    try {
      return await activeSyncPromise;
    } finally {
      activeSyncPromise = null;
    }
  },

  /**
   * Admin RPC: Updates an order status in Supabase (requires Admin PIN)
   */
  async updateOrderStatus(
    orderId: string,
    status: Order['status'],
    adminPin: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseReady() || !adminPin) {
      return { success: false, error: 'Admin authorization required to update order status.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_update_order_status', {
        p_admin_pin: adminPin,
        p_order_id: orderId,
        p_status: status,
      });
      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.message || 'Status update failed' };
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  /**
   * Admin RPC: Seeds Supabase with official catalog products and default sales staff
   */
  async seedInitialData(adminPin: string): Promise<{ success: boolean; count: number; error?: string }> {
    if (!adminPin) {
      return { success: false, count: 0, error: 'Admin PIN required.' };
    }
    try {
      let count = 0;
      for (const prod of DEFAULT_PRODUCTS) {
        const res = await this.upsertProduct(prod, adminPin);
        if (res.success) count++;
        else if (res.error && count === 0) {
          return { success: false, count: 0, error: res.error };
        }
      }
      for (const boy of DEFAULT_SALES_BOYS) {
        await this.upsertSalesBoy(boy, adminPin);
      }
      return { success: count > 0, count };
    } catch (e: any) {
      return { success: false, count: 0, error: e.message };
    }
  },
};
