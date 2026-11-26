import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Order, Product } from '../types';

const { rpcMock, fromMock, isSupabaseReadyMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  isSupabaseReadyMock: vi.fn(() => true),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
  },
  isSupabaseReady: isSupabaseReadyMock,
}));

import { SupabaseService } from './supabaseService';

const CATALOG: Product[] = [
  {
    id: 'p-1',
    name: 'Premium Mustard Oil 1L',
    code: 'MO-1L',
    price: 150.5,
    category: 'Oil',
    active: true,
  },
  {
    id: 'p-2',
    name: 'Inactive Item',
    code: 'IN-01',
    price: 100,
    category: 'General',
    active: false,
  },
];

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord-1700000000000',
    orderId: 'ORD-20261125-S1-001-ABC',
    idempotencyKey: 'idemp_test_123',
    shopName: 'Shree Ganesh Kirana',
    shopPhone: '9876543210',
    shopAddress: 'Main Market Road',
    salesBoyId: 'sb-1',
    salesBoyName: 'Rahul Sharma',
    orderDate: '25/11/2026',
    orderTime: '10:30 AM',
    timestamp: 1700000000000,
    totalItems: 1,
    totalQuantity: 2,
    grandTotal: 301,
    status: 'Confirmed',
    syncStatus: 'pending',
    items: [
      {
        productId: 'p-1',
        productName: 'Premium Mustard Oil 1L',
        productCode: 'MO-1L',
        quantity: 2,
        price: 150.5,
        amount: 301,
      },
    ],
    ...overrides,
  };
}

describe('SupabaseService.submitOrder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isSupabaseReadyMock.mockReturnValue(true);
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('confirms order via submit_sales_order RPC and normalizes empty idempotencyKey to null', async () => {
    rpcMock.mockResolvedValueOnce({
      data: {
        success: true,
        order_id: 'ORD-20261125-007',
        grand_total: 301,
        total_quantity: 2,
        total_items: 1,
        message: 'Order confirmed and saved to cloud!',
      },
      error: null,
    });

    const result = await SupabaseService.submitOrder(
      makeOrder({ idempotencyKey: '   ' }),
      CATALOG
    );

    expect(rpcMock).toHaveBeenCalledTimes(1);
    const [fnName, args] = rpcMock.mock.calls[0];
    expect(fnName).toBe('submit_sales_order');
    expect(args.p_order.idempotency_key).toBeNull();
    expect(args.p_order.grand_total).toBe(301);

    expect(result.success).toBe(true);
    expect(result.syncStatus).toBe('synced');
    expect(result.order.orderId).toBe('ORD-20261125-007');
    expect(result.order.syncStatus).toBe('synced');
  });

  it('returns idempotent synced result when RPC detects duplicate submission', async () => {
    rpcMock.mockResolvedValueOnce({
      data: {
        success: true,
        order_id: 'ORD-20261125-004',
        grand_total: 301,
        total_quantity: 2,
        total_items: 1,
        is_duplicate: true,
        message: 'Order already recorded successfully (Idempotent)',
      },
      error: null,
    });

    const result = await SupabaseService.submitOrder(makeOrder(), CATALOG);

    expect(result.success).toBe(true);
    expect(result.isDuplicate).toBe(true);
    expect(result.syncStatus).toBe('synced');
    expect(result.order.orderId).toBe('ORD-20261125-004');
  });

  it('falls back to direct orders + order_items insert when RPC is missing (42883)', async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: {
        code: '42883',
        message: 'function public.submit_sales_order(jsonb) does not exist',
      },
    });

    const maybeSingleMock = vi.fn().mockResolvedValueOnce({ data: null, error: null });
    const eqMock = vi.fn(() => ({ maybeSingle: maybeSingleMock }));
    const selectMock = vi.fn(() => ({ eq: eqMock }));
    const ordersInsertMock = vi.fn().mockResolvedValueOnce({ error: null });
    const itemsInsertMock = vi.fn().mockResolvedValueOnce({ error: null });

    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: selectMock,
          insert: ordersInsertMock,
        };
      }
      if (table === 'order_items') {
        return {
          insert: itemsInsertMock,
        };
      }
      return {};
    });

    const result = await SupabaseService.submitOrder(makeOrder(), CATALOG);

    expect(rpcMock).toHaveBeenCalledWith('submit_sales_order', expect.any(Object));
    expect(ordersInsertMock).toHaveBeenCalledTimes(1);
    expect(itemsInsertMock).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(result.syncStatus).toBe('synced');
    expect(result.order.syncStatus).toBe('synced');
  });

  it('queues order as pending when browser is offline without calling Supabase', async () => {
    vi.stubGlobal('navigator', { onLine: false });

    const result = await SupabaseService.submitOrder(makeOrder(), CATALOG);

    expect(rpcMock).not.toHaveBeenCalled();
    expect(fromMock).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.syncStatus).toBe('pending');
    expect(result.order.syncStatus).toBe('pending');
    expect(result.error).toContain('offline');
  });

  it('queues order as pending when Supabase fetch throws a network error', async () => {
    rpcMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await SupabaseService.submitOrder(makeOrder(), CATALOG);

    expect(result.success).toBe(false);
    expect(result.syncStatus).toBe('pending');
    expect(result.order.syncStatus).toBe('pending');
  });

  it('rejects orders referencing inactive or missing products without calling Supabase', async () => {
    const badOrder = makeOrder({
      items: [
        {
          productId: 'p-2',
          productName: 'Inactive Item',
          productCode: 'IN-01',
          quantity: 1,
          price: 100,
          amount: 100,
        },
      ],
    });

    const result = await SupabaseService.submitOrder(badOrder, CATALOG);

    expect(rpcMock).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.syncStatus).toBe('failed');
    expect(result.error).toContain('deactivated');
  });
});
