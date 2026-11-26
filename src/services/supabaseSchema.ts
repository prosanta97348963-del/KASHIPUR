export const SUPABASE_SECURITY_MIGRATION_SQL = `-- =====================================================================
-- A.R SELLS SUPABASE SECURITY HARDENING & ATOMIC TRANSACTION MIGRATION
-- Safe, non-destructive, and 100% re-runnable in Supabase SQL Editor.
-- =====================================================================

-- 0. Enable pgcrypto for bcrypt PIN hashing
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Core Tables (Non-destructive)
CREATE TABLE IF NOT EXISTS public.products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    price NUMERIC NOT NULL DEFAULT 0,
    category TEXT,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sales_boys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mobile TEXT NOT NULL UNIQUE,
    pin TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.orders (
    id TEXT PRIMARY KEY,
    order_id TEXT UNIQUE NOT NULL,
    idempotency_key TEXT UNIQUE,
    shop_name TEXT NOT NULL,
    shop_phone TEXT NOT NULL,
    shop_address TEXT NOT NULL,
    sales_boy_id TEXT,
    sales_boy_name TEXT NOT NULL,
    order_date TEXT NOT NULL,
    order_time TEXT NOT NULL,
    timestamp BIGINT NOT NULL,
    total_items INTEGER NOT NULL DEFAULT 0,
    total_quantity INTEGER NOT NULL DEFAULT 0,
    grand_total NUMERIC NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Confirmed',
    sync_status TEXT NOT NULL DEFAULT 'synced',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'synced';

CREATE TABLE IF NOT EXISTS public.order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    product_code TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    price NUMERIC NOT NULL DEFAULT 0,
    amount NUMERIC NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.company_settings (
    id TEXT PRIMARY KEY DEFAULT 'default',
    company_name TEXT NOT NULL DEFAULT 'A.R SELLS',
    whatsapp_number TEXT NOT NULL DEFAULT '919876543210',
    admin_pin TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT '₹',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.daily_order_counter (
    order_date TEXT PRIMARY KEY,
    current_seq INTEGER NOT NULL DEFAULT 0
);

-- Brute-force protection / lockout tracking table (server-only access via SECURITY DEFINER)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
    attempt_key TEXT PRIMARY KEY,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Safe, Idempotent Data Hardening Migrations
-- Ensure default company_settings row exists with hashed default PIN ('9999')
INSERT INTO public.company_settings (id, company_name, whatsapp_number, admin_pin, currency)
VALUES ('default', 'A.R SELLS', '919876543210', crypt('9999', gen_salt('bf')), '₹')
ON CONFLICT (id) DO NOTHING;

-- Hash any legacy plain-text salesman PINs (skips already-hashed bcrypt values)
UPDATE public.sales_boys
SET pin = crypt(TRIM(pin), gen_salt('bf'))
WHERE pin IS NOT NULL
  AND TRIM(pin) <> ''
  AND pin !~ '^\\$2[aby]\\$';

-- Hash any legacy plain-text admin PIN (skips already-hashed bcrypt values)
UPDATE public.company_settings
SET admin_pin = crypt(TRIM(admin_pin), gen_salt('bf'))
WHERE admin_pin IS NOT NULL
  AND TRIM(admin_pin) <> ''
  AND admin_pin !~ '^\\$2[aby]\\$';

-- Treat empty idempotency_key values as NULL so UNIQUE constraint never collides
UPDATE public.orders
SET idempotency_key = NULL
WHERE idempotency_key IS NOT NULL
  AND TRIM(idempotency_key) = '';

-- 3. Enable Row Level Security (RLS) on ALL tables
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_boys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_order_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;

-- 4. Drop old permissive / legacy policies safely
DROP POLICY IF EXISTS "Public read/write products" ON public.products;
DROP POLICY IF EXISTS "Allow read active products" ON public.products;
DROP POLICY IF EXISTS "Allow manage products" ON public.products;

DROP POLICY IF EXISTS "Public read/write sales_boys" ON public.sales_boys;
DROP POLICY IF EXISTS "Allow read active sales boys" ON public.sales_boys;
DROP POLICY IF EXISTS "Allow manage sales boys" ON public.sales_boys;

DROP POLICY IF EXISTS "Public read/write orders" ON public.orders;
DROP POLICY IF EXISTS "Allow read orders" ON public.orders;
DROP POLICY IF EXISTS "Allow insert orders" ON public.orders;
DROP POLICY IF EXISTS "Allow update order status" ON public.orders;

DROP POLICY IF EXISTS "Public read/write order_items" ON public.order_items;
DROP POLICY IF EXISTS "Allow read order items" ON public.order_items;
DROP POLICY IF EXISTS "Allow insert order items" ON public.order_items;

DROP POLICY IF EXISTS "Public read/write company_settings" ON public.company_settings;
DROP POLICY IF EXISTS "Allow read settings" ON public.company_settings;
DROP POLICY IF EXISTS "Allow read public settings" ON public.company_settings;
DROP POLICY IF EXISTS "Allow update settings" ON public.company_settings;

-- 5. Least-Privilege Grants & Hardened RLS Policies
-- Products: Anonymous users can ONLY read active products; writes go through admin RPCs
REVOKE ALL ON public.products FROM anon, authenticated;
GRANT SELECT ON public.products TO anon, authenticated;
CREATE POLICY "Allow read active products"
  ON public.products
  FOR SELECT
  USING (active = true);

-- Sales Boys: NO anonymous SELECT or writes (PIN checks & listings go through SECURITY DEFINER RPCs)
REVOKE ALL ON public.sales_boys FROM anon, authenticated;

-- Company Settings: NO anonymous SELECT on admin_pin; only public metadata columns readable
REVOKE ALL ON public.company_settings FROM anon, authenticated;
GRANT SELECT (id, company_name, whatsapp_number, currency, updated_at)
  ON public.company_settings
  TO anon, authenticated;
CREATE POLICY "Allow read public settings"
  ON public.company_settings
  FOR SELECT
  USING (true);

-- Orders & Order Items: Read & validated Insert only (status updates go through admin RPC)
REVOKE ALL ON public.orders FROM anon, authenticated;
GRANT SELECT, INSERT ON public.orders TO anon, authenticated;
CREATE POLICY "Allow read orders"
  ON public.orders
  FOR SELECT
  USING (true);
CREATE POLICY "Allow insert orders"
  ON public.orders
  FOR INSERT
  WITH CHECK (
    total_quantity > 0
    AND grand_total >= 0
    AND TRIM(shop_name) <> ''
    AND TRIM(shop_phone) <> ''
  );

REVOKE ALL ON public.order_items FROM anon, authenticated;
GRANT SELECT, INSERT ON public.order_items TO anon, authenticated;
CREATE POLICY "Allow read order items"
  ON public.order_items
  FOR SELECT
  USING (true);
CREATE POLICY "Allow insert order items"
  ON public.order_items
  FOR INSERT
  WITH CHECK (quantity > 0);

-- Internal counter & rate limit tables: completely locked from direct client access
REVOKE ALL ON public.daily_order_counter FROM anon, authenticated;
REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated;

-- =====================================================================
-- 6. SECURITY DEFINER RPCs (Fixed search_path, hashed PINs & rate limits)
-- =====================================================================

-- 6A. Verify Admin PIN with pgcrypto & brute-force lockout (5 attempts -> 5 min lockout)
CREATE OR REPLACE FUNCTION public.verify_admin_pin(p_admin_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_key CONSTANT TEXT := 'admin:default';
  v_limit public.auth_rate_limits%ROWTYPE;
  v_pin_hash TEXT;
  v_clean_pin TEXT;
  v_new_attempts INTEGER;
  v_lock_mins INTEGER;
BEGIN
  v_clean_pin := TRIM(COALESCE(p_admin_pin, ''));
  IF v_clean_pin = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Admin PIN is required.');
  END IF;

  -- Check temporary lockout
  SELECT * INTO v_limit FROM public.auth_rate_limits WHERE attempt_key = v_key;
  IF FOUND AND v_limit.locked_until IS NOT NULL AND v_limit.locked_until > NOW() THEN
    v_lock_mins := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_limit.locked_until - NOW())) / 60)::INTEGER);
    RETURN jsonb_build_object(
      'success', false,
      'locked', true,
      'message', 'Too many failed Admin PIN attempts. Please try again in ' || v_lock_mins || ' minute(s).'
    );
  END IF;

  SELECT admin_pin INTO v_pin_hash FROM public.company_settings WHERE id = 'default' LIMIT 1;
  IF v_pin_hash IS NULL OR TRIM(v_pin_hash) = '' THEN
    v_pin_hash := crypt('9999', gen_salt('bf'));
  END IF;

  IF crypt(v_clean_pin, v_pin_hash) = v_pin_hash THEN
    DELETE FROM public.auth_rate_limits WHERE attempt_key = v_key;
    RETURN jsonb_build_object('success', true);
  END IF;

  -- Record failed attempt
  v_new_attempts := COALESCE(v_limit.failed_attempts, 0) + 1;
  IF v_limit.locked_until IS NOT NULL AND v_limit.locked_until <= NOW() THEN
    v_new_attempts := 1;
  END IF;

  INSERT INTO public.auth_rate_limits (attempt_key, failed_attempts, locked_until, last_attempt_at)
  VALUES (
    v_key,
    v_new_attempts,
    CASE WHEN v_new_attempts >= 5 THEN NOW() + INTERVAL '5 minutes' ELSE NULL END,
    NOW()
  )
  ON CONFLICT (attempt_key) DO UPDATE SET
    failed_attempts = EXCLUDED.failed_attempts,
    locked_until = EXCLUDED.locked_until,
    last_attempt_at = NOW();

  IF v_new_attempts >= 5 THEN
    RETURN jsonb_build_object(
      'success', false,
      'locked', true,
      'message', 'Too many failed Admin PIN attempts. Locked for 5 minutes.'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'message', 'Access Denied: Incorrect Admin PIN (' || (5 - v_new_attempts) || ' attempts remaining).'
  );
END;
$$;

-- 6B. Verify Salesman Login with pgcrypto & brute-force lockout
CREATE OR REPLACE FUNCTION public.verify_salesman_login(p_mobile TEXT, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_mobile TEXT;
  v_clean_pin TEXT;
  v_key TEXT;
  v_limit public.auth_rate_limits%ROWTYPE;
  v_boy public.sales_boys%ROWTYPE;
  v_new_attempts INTEGER;
  v_lock_mins INTEGER;
BEGIN
  v_clean_mobile := TRIM(COALESCE(p_mobile, ''));
  v_clean_pin := TRIM(COALESCE(p_pin, ''));
  v_key := 'salesman:' || v_clean_mobile;

  IF v_clean_mobile = '' OR v_clean_pin = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Mobile number and PIN are required.');
  END IF;

  -- Check temporary lockout
  SELECT * INTO v_limit FROM public.auth_rate_limits WHERE attempt_key = v_key;
  IF FOUND AND v_limit.locked_until IS NOT NULL AND v_limit.locked_until > NOW() THEN
    v_lock_mins := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_limit.locked_until - NOW())) / 60)::INTEGER);
    RETURN jsonb_build_object(
      'success', false,
      'locked', true,
      'message', 'Too many failed PIN attempts. Account locked for ' || v_lock_mins || ' minute(s).'
    );
  END IF;

  SELECT * INTO v_boy FROM public.sales_boys
  WHERE TRIM(mobile) = v_clean_mobile
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'Salesman not found with this mobile number.');
  END IF;

  IF NOT v_boy.active THEN
    RETURN jsonb_build_object('success', false, 'message', 'This salesman account has been deactivated. Please contact your manager.');
  END IF;

  IF crypt(v_clean_pin, v_boy.pin) = v_boy.pin THEN
    DELETE FROM public.auth_rate_limits WHERE attempt_key = v_key;
    RETURN jsonb_build_object(
      'success', true,
      'salesman', jsonb_build_object(
        'id', v_boy.id,
        'name', v_boy.name,
        'mobile', v_boy.mobile,
        'active', v_boy.active
      )
    );
  END IF;

  -- Record failed attempt
  v_new_attempts := COALESCE(v_limit.failed_attempts, 0) + 1;
  IF v_limit.locked_until IS NOT NULL AND v_limit.locked_until <= NOW() THEN
    v_new_attempts := 1;
  END IF;

  INSERT INTO public.auth_rate_limits (attempt_key, failed_attempts, locked_until, last_attempt_at)
  VALUES (
    v_key,
    v_new_attempts,
    CASE WHEN v_new_attempts >= 5 THEN NOW() + INTERVAL '5 minutes' ELSE NULL END,
    NOW()
  )
  ON CONFLICT (attempt_key) DO UPDATE SET
    failed_attempts = EXCLUDED.failed_attempts,
    locked_until = EXCLUDED.locked_until,
    last_attempt_at = NOW();

  IF v_new_attempts >= 5 THEN
    RETURN jsonb_build_object(
      'success', false,
      'locked', true,
      'message', 'Too many failed PIN attempts. Locked for 5 minutes.'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'message', 'Incorrect Salesman PIN (' || (5 - v_new_attempts) || ' attempts remaining).'
  );
END;
$$;

-- 6C. Public Salesmen List (Returns ONLY id, name, mobile, active — NEVER pin)
CREATE OR REPLACE FUNCTION public.get_active_salesmen()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', id,
          'name', name,
          'mobile', mobile,
          'active', active
        ) ORDER BY name
      )
      FROM public.sales_boys
      WHERE active = true
    ),
    '[]'::jsonb
  );
END;
$$;

-- 6D. Public Company Settings (NEVER returns admin_pin)
CREATE OR REPLACE FUNCTION public.get_public_company_settings()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.company_settings%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.company_settings WHERE id = 'default' LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'company_name', 'A.R SELLS',
      'whatsapp_number', '919876543210',
      'currency', '₹'
    );
  END IF;
  RETURN jsonb_build_object(
    'company_name', v_row.company_name,
    'whatsapp_number', v_row.whatsapp_number,
    'currency', v_row.currency
  );
END;
$$;

-- 6E. Admin List Salesmen (Requires Admin PIN; NEVER returns pin)
CREATE OR REPLACE FUNCTION public.admin_list_sales_boys(p_admin_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'salesmen', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', id,
            'name', name,
            'mobile', mobile,
            'active', active
          ) ORDER BY name
        )
        FROM public.sales_boys
      ),
      '[]'::jsonb
    )
  );
END;
$$;

-- 6F. Admin Upsert Product (Requires Admin PIN)
CREATE OR REPLACE FUNCTION public.admin_upsert_product(p_admin_pin TEXT, p_product JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
  v_id TEXT;
  v_name TEXT;
  v_code TEXT;
  v_price NUMERIC;
  v_category TEXT;
  v_active BOOLEAN;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  v_id := NULLIF(TRIM(COALESCE(p_product->>'id', '')), '');
  v_name := NULLIF(TRIM(COALESCE(p_product->>'name', '')), '');
  v_code := NULLIF(TRIM(COALESCE(p_product->>'code', '')), '');
  v_price := ROUND(COALESCE((p_product->>'price')::NUMERIC, 0), 2);
  v_category := COALESCE(NULLIF(TRIM(p_product->>'category'), ''), 'General');
  v_active := COALESCE((p_product->>'active')::BOOLEAN, true);

  IF v_id IS NULL OR v_name IS NULL OR v_code IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'Product id, name, and code are required.');
  END IF;

  IF v_price < 0 THEN
    RETURN jsonb_build_object('success', false, 'message', 'Product price cannot be negative.');
  END IF;

  INSERT INTO public.products (id, name, code, price, category, active)
  VALUES (v_id, v_name, v_code, v_price, v_category, v_active)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    code = EXCLUDED.code,
    price = EXCLUDED.price,
    category = EXCLUDED.category,
    active = EXCLUDED.active;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- 6G. Admin Delete Product (Requires Admin PIN)
CREATE OR REPLACE FUNCTION public.admin_delete_product(p_admin_pin TEXT, p_product_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  DELETE FROM public.products WHERE id = p_product_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 6H. Admin Upsert Salesman (Requires Admin PIN, hashes PIN with pgcrypto)
CREATE OR REPLACE FUNCTION public.admin_upsert_sales_boy(p_admin_pin TEXT, p_sales_boy JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth JSONB;
  v_id TEXT;
  v_name TEXT;
  v_mobile TEXT;
  v_raw_pin TEXT;
  v_active BOOLEAN;
  v_existing_pin TEXT;
  v_final_pin TEXT;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  v_id := NULLIF(TRIM(COALESCE(p_sales_boy->>'id', '')), '');
  v_name := NULLIF(TRIM(COALESCE(p_sales_boy->>'name', '')), '');
  v_mobile := NULLIF(TRIM(COALESCE(p_sales_boy->>'mobile', '')), '');
  v_raw_pin := NULLIF(TRIM(COALESCE(p_sales_boy->>'pin', '')), '');
  v_active := COALESCE((p_sales_boy->>'active')::BOOLEAN, true);

  IF v_id IS NULL OR v_name IS NULL OR v_mobile IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'Salesman id, name, and mobile are required.');
  END IF;

  SELECT pin INTO v_existing_pin FROM public.sales_boys WHERE id = v_id;

  IF v_raw_pin IS NOT NULL THEN
    IF v_raw_pin ~ '^\\$2[aby]\\$' THEN
      v_final_pin := v_raw_pin;
    ELSE
      v_final_pin := crypt(v_raw_pin, gen_salt('bf'));
    END IF;
  ELSIF v_existing_pin IS NOT NULL THEN
    v_final_pin := v_existing_pin;
  ELSE
    v_final_pin := crypt('1234', gen_salt('bf'));
  END IF;

  INSERT INTO public.sales_boys (id, name, mobile, pin, active)
  VALUES (v_id, v_name, v_mobile, v_final_pin, v_active)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    mobile = EXCLUDED.mobile,
    pin = EXCLUDED.pin,
    active = EXCLUDED.active;

  RETURN jsonb_build_object(
    'success', true,
    'salesman', jsonb_build_object(
      'id', v_id,
      'name', v_name,
      'mobile', v_mobile,
      'active', v_active
    )
  );
END;
$$;

-- 6I. Admin Delete Salesman (Requires Admin PIN)
CREATE OR REPLACE FUNCTION public.admin_delete_sales_boy(p_admin_pin TEXT, p_sales_boy_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  DELETE FROM public.sales_boys WHERE id = p_sales_boy_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 6J. Admin Update Company Settings (Requires Admin PIN; hashes new_admin_pin if provided)
CREATE OR REPLACE FUNCTION public.admin_update_company_settings(p_admin_pin TEXT, p_settings JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth JSONB;
  v_company_name TEXT;
  v_whatsapp TEXT;
  v_currency TEXT;
  v_new_pin TEXT;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  v_company_name := COALESCE(NULLIF(TRIM(p_settings->>'company_name'), ''), 'A.R SELLS');
  v_whatsapp := COALESCE(NULLIF(TRIM(p_settings->>'whatsapp_number'), ''), '919876543210');
  v_currency := COALESCE(NULLIF(TRIM(p_settings->>'currency'), ''), '₹');
  v_new_pin := NULLIF(TRIM(COALESCE(p_settings->>'new_admin_pin', '')), '');

  IF v_new_pin IS NOT NULL AND LENGTH(v_new_pin) < 4 THEN
    RETURN jsonb_build_object('success', false, 'message', 'New Admin PIN must be at least 4 digits.');
  END IF;

  UPDATE public.company_settings
  SET
    company_name = v_company_name,
    whatsapp_number = v_whatsapp,
    currency = v_currency,
    admin_pin = CASE
      WHEN v_new_pin IS NOT NULL THEN crypt(v_new_pin, gen_salt('bf'))
      ELSE admin_pin
    END,
    updated_at = NOW()
  WHERE id = 'default';

  RETURN jsonb_build_object('success', true);
END;
$$;

-- 6K. Admin Update Order Status (Requires Admin PIN)
CREATE OR REPLACE FUNCTION public.admin_update_order_status(p_admin_pin TEXT, p_order_id TEXT, p_status TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
BEGIN
  v_auth := public.verify_admin_pin(p_admin_pin);
  IF NOT COALESCE((v_auth->>'success')::BOOLEAN, false) THEN
    RETURN v_auth;
  END IF;

  IF p_status NOT IN ('Pending', 'Confirmed', 'Completed', 'Cancelled') THEN
    RETURN jsonb_build_object('success', false, 'message', 'Invalid order status.');
  END IF;

  UPDATE public.orders SET status = p_status WHERE id = p_order_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 6L. Transactional Order Submission RPC (Asia/Kolkata daily counter + NULL empty idempotency_key)
CREATE OR REPLACE FUNCTION public.submit_sales_order(p_order JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idempotency_key TEXT;
  v_existing_order public.orders%ROWTYPE;
  v_client_id TEXT;
  v_order_id TEXT;
  v_shop_name TEXT;
  v_shop_phone TEXT;
  v_shop_address TEXT;
  v_sales_boy_id TEXT;
  v_sales_boy_name TEXT;
  v_db_boy_name TEXT;
  v_boy_active BOOLEAN;
  v_order_date TEXT;
  v_order_time TEXT;
  v_timestamp BIGINT;
  v_status TEXT;
  v_items JSONB;
  v_item JSONB;
  v_prod_id TEXT;
  v_prod_name TEXT;
  v_prod_code TEXT;
  v_price NUMERIC;
  v_qty INTEGER;
  v_amount NUMERIC;
  v_total_qty INTEGER := 0;
  v_grand_total NUMERIC := 0;
  v_total_items INTEGER := 0;
  v_ist_now TIMESTAMP;
  v_date_str TEXT;
  v_seq INTEGER;
BEGIN
  -- Treat empty/whitespace idempotency_key strictly as NULL
  v_idempotency_key := NULLIF(TRIM(COALESCE(p_order->>'idempotency_key', '')), '');
  v_client_id := COALESCE(NULLIF(TRIM(p_order->>'id'), ''), 'ord-' || (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT::TEXT);

  -- 1. Idempotency Check: if order already exists, return existing record safely
  IF v_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_order FROM public.orders WHERE idempotency_key = v_idempotency_key LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'order_id', v_existing_order.order_id,
        'id', v_existing_order.id,
        'grand_total', v_existing_order.grand_total,
        'total_quantity', v_existing_order.total_quantity,
        'total_items', v_existing_order.total_items,
        'status', v_existing_order.status,
        'is_duplicate', true,
        'message', 'Order already recorded successfully (Idempotent)'
      );
    END IF;
  END IF;

  v_ist_now := NOW() AT TIME ZONE 'Asia/Kolkata';
  v_date_str := to_char(v_ist_now, 'YYYYMMDD');

  v_shop_name := TRIM(COALESCE(p_order->>'shop_name', ''));
  v_shop_phone := TRIM(COALESCE(p_order->>'shop_phone', ''));
  v_shop_address := TRIM(COALESCE(p_order->>'shop_address', ''));
  v_sales_boy_id := NULLIF(TRIM(COALESCE(p_order->>'sales_boy_id', '')), '');
  v_sales_boy_name := TRIM(COALESCE(p_order->>'sales_boy_name', 'Salesman'));
  v_order_date := COALESCE(NULLIF(TRIM(p_order->>'order_date'), ''), to_char(v_ist_now, 'DD/MM/YYYY'));
  v_order_time := COALESCE(NULLIF(TRIM(p_order->>'order_time'), ''), to_char(v_ist_now, 'HH12:MI AM'));
  v_timestamp := COALESCE((p_order->>'timestamp')::BIGINT, (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT);
  v_status := COALESCE(NULLIF(TRIM(p_order->>'status'), ''), 'Confirmed');
  v_items := p_order->'items';

  -- Validation: shop name, phone & items
  IF v_shop_name = '' THEN
    RAISE EXCEPTION 'Shop Name is required';
  END IF;
  IF v_shop_phone = '' THEN
    RAISE EXCEPTION 'Shop Phone is required';
  END IF;
  IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'Order must contain at least one product item';
  END IF;

  -- Verify salesman status if salesman ID exists in DB
  IF v_sales_boy_id IS NOT NULL THEN
    SELECT name, active INTO v_db_boy_name, v_boy_active
    FROM public.sales_boys
    WHERE id = v_sales_boy_id;
    IF FOUND THEN
      IF NOT v_boy_active THEN
        RAISE EXCEPTION 'Salesman account is deactivated';
      END IF;
      v_sales_boy_name := v_db_boy_name;
    END IF;
  END IF;

  -- 2. Generate Central Unique Sequential Order ID in Asia/Kolkata date
  INSERT INTO public.daily_order_counter (order_date, current_seq)
  VALUES (v_date_str, 1)
  ON CONFLICT (order_date)
  DO UPDATE SET current_seq = public.daily_order_counter.current_seq + 1
  RETURNING current_seq INTO v_seq;

  v_order_id := 'ORD-' || v_date_str || '-' || lpad(v_seq::TEXT, 3, '0');

  -- 3. Calculate authoritative prices and totals strictly from active catalog
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    v_prod_id := v_item->>'product_id';
    v_qty := (v_item->>'quantity')::INTEGER;

    IF v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT name, code, price INTO v_prod_name, v_prod_code, v_price
    FROM public.products
    WHERE id = v_prod_id AND active = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product "%" is not found or inactive in catalog', COALESCE(v_item->>'product_name', v_prod_id);
    END IF;

    v_amount := ROUND((v_price * v_qty)::NUMERIC, 2);
    v_total_qty := v_total_qty + v_qty;
    v_grand_total := v_grand_total + v_amount;
    v_total_items := v_total_items + 1;
  END LOOP;

  IF v_total_items = 0 THEN
    RAISE EXCEPTION 'Order contains no valid items with quantity > 0';
  END IF;

  -- 4. Atomically Insert Order Header
  INSERT INTO public.orders (
    id, order_id, idempotency_key, shop_name, shop_phone, shop_address,
    sales_boy_id, sales_boy_name, order_date, order_time, timestamp,
    total_items, total_quantity, grand_total, status, sync_status
  ) VALUES (
    v_client_id, v_order_id, v_idempotency_key, v_shop_name, v_shop_phone, v_shop_address,
    v_sales_boy_id, v_sales_boy_name, v_order_date, v_order_time, v_timestamp,
    v_total_items, v_total_qty, v_grand_total, v_status, 'synced'
  );

  -- 5. Atomically Insert Order Items using authoritative prices
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    v_prod_id := v_item->>'product_id';
    v_qty := (v_item->>'quantity')::INTEGER;

    IF v_qty IS NOT NULL AND v_qty > 0 THEN
      SELECT name, code, price INTO v_prod_name, v_prod_code, v_price
      FROM public.products
      WHERE id = v_prod_id AND active = true;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Product "%" is not found or inactive in catalog', COALESCE(v_item->>'product_name', v_prod_id);
      END IF;

      v_amount := ROUND((v_price * v_qty)::NUMERIC, 2);

      INSERT INTO public.order_items (
        id, order_id, product_id, product_name, product_code, quantity, price, amount
      ) VALUES (
        v_client_id || '-it-' || v_prod_id,
        v_client_id,
        v_prod_id,
        v_prod_name,
        v_prod_code,
        v_qty,
        v_price,
        v_amount
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order_id,
    'id', v_client_id,
    'grand_total', v_grand_total,
    'total_quantity', v_total_qty,
    'total_items', v_total_items,
    'status', v_status
  );
END;
$$;

-- 7. Explicit RPC Execute Grants
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_salesman_login(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_active_salesmen() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_company_settings() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_sales_boys(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_product(TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_product(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_sales_boy(TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_sales_boy(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_company_settings(TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_order_status(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_sales_order(JSONB) TO anon, authenticated;
`;
