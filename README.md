# A.R SELLS — Mobile Sales Order PWA

Mobile-first sales order taking, offline queue, and WhatsApp order sharing application built with React 19, Vite 8, Tailwind CSS v4, and Supabase.

## Requirements

- **Node.js `>= 20`**
- **npm** (uses `package-lock.json`)
- A **Supabase** project (free tier works cleanly)

## 1. Install Dependencies

```bash
npm install
```

## 2. Configure Environment Variables

Copy `.env.example` to `.env` and add your Supabase project details (use only the **public anon/publishable key**, never a `service_role` key):

```bash
cp .env.example .env
```

```env
VITE_SUPABASE_URL="https://your-project-id.supabase.co"
VITE_SUPABASE_ANON_KEY="your-anon-publishable-key"
```

> You can also configure or override the Supabase URL & Anon Key inside the app under **Admin → Settings → Supabase Database Setup** (stored in `localStorage`). Environment variables take priority when present.

## 3. Run Supabase Security & Schema SQL

1. Open your **Supabase Dashboard → SQL Editor → New Query**.
2. Paste and run the full contents of [`supabase/migrations/20261125_security_hardening.sql`](./supabase/migrations/20261125_security_hardening.sql) (also available via the **Copy SQL** button inside **Admin → Settings**).
3. The script is non-destructive and safely re-runnable:
   - Enables `pgcrypto` and hashes any existing plain-text salesman/admin PINs (`bcrypt`).
   - Locks down RLS policies so anonymous users can only read active products and cannot read `sales_boys` or `company_settings.admin_pin`.
   - Routes salesman login, admin PIN verification (with 5-attempt lockout), and all admin CRUD operations through `SECURITY DEFINER` RPCs.
   - Creates `submit_sales_order` for atomic order + line-item insertion, idempotency protection, and centralized daily sequential order numbers in `Asia/Kolkata` timezone.
4. After running the SQL, open **Admin → Settings** in the app (default Admin PIN is `9999`—change it immediately in Settings) and click **Push Catalog & Staff to Cloud** to upload products and staff accounts if your database is empty.

## 4. Development & Verification

Start the local dev server on port `3000`:

```bash
npm run dev
```

Run typechecking, unit tests, and production build:

```bash
npx tsc --noEmit
npx vitest run
npx vite build
```

## 5. Build & Deploy

`npm run build` (`npx vite build`) outputs a static bundle and PWA service worker (`sw.js` and `manifest.webmanifest`) into `dist/`.

Deploy `dist/` to any HTTPS static host (Vercel, Netlify, Cloudflare Pages, Firebase Hosting, etc.). HTTPS is required in production for PWA installation and offline service worker caching.
