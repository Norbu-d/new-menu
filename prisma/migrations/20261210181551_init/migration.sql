-- CreateEnum
CREATE TYPE "ShopStatus" AS ENUM ('trial', 'active', 'suspended');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('owner', 'worker');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('open', 'paid', 'void');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('pending', 'preparing', 'served', 'cancelled');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('cash', 'mbob', 'other');

-- CreateEnum
CREATE TYPE "SubscriptionPlan" AS ENUM ('menu_only', 'sink', 'full');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('trialing', 'active', 'past_due', 'cancelled');

-- CreateTable
CREATE TABLE "shops" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "tin" TEXT,
    "gst_registered" BOOLEAN NOT NULL DEFAULT false,
    "prices_include_gst" BOOLEAN NOT NULL DEFAULT true,
    "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 5.00,
    "invoice_prefix" TEXT NOT NULL DEFAULT 'INV',
    "business_day_cutoff" SMALLINT NOT NULL DEFAULT 240,
    "status" "ShopStatus" NOT NULL DEFAULT 'trial',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "role" "UserRole" NOT NULL,
    "email" TEXT,
    "password_hash" TEXT,
    "pin_hash" TEXT,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "device_secret_hash" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tables" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "token_version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_items" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_dzongkha" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "category" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_veg" BOOLEAN NOT NULL DEFAULT false,
    "tax_code" TEXT,
    "is_exempt" BOOLEAN NOT NULL DEFAULT false,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "table_sessions" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'open',
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(6),
    "paid_at" TIMESTAMPTZ(6),
    "payment_method" "PaymentMethod",
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "gst_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "service_charge" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "rounding" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "invoice_serial" INTEGER,
    "closed_by" UUID,

    CONSTRAINT "table_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL,
    "shop_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'pending',
    "short_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name_snapshot" TEXT NOT NULL,
    "price_snapshot" DECIMAL(12,2) NOT NULL,
    "gst_rate_snapshot" DECIMAL(5,2) NOT NULL,
    "gst_amount" DECIMAL(12,2) NOT NULL,
    "qty" INTEGER NOT NULL,
    "note" TEXT,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "from_status" "OrderStatus",
    "to_status" "OrderStatus" NOT NULL,
    "actor_user_id" UUID,
    "device_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_counters" (
    "shop_id" UUID NOT NULL,
    "next_serial" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "invoice_counters_pkey" PRIMARY KEY ("shop_id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'trialing',
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "subscription_id" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "recorded_by" TEXT NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shops_slug_key" ON "shops"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_shop_id_id_key" ON "users"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "users_shop_id_email_key" ON "users"("shop_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "devices_shop_id_id_key" ON "devices"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_shop_id_label_key" ON "devices"("shop_id", "label");

-- CreateIndex
CREATE UNIQUE INDEX "tables_shop_id_id_key" ON "tables"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tables_shop_id_label_key" ON "tables"("shop_id", "label");

-- CreateIndex
CREATE UNIQUE INDEX "tables_shop_id_token_key" ON "tables"("shop_id", "token");

-- CreateIndex
CREATE INDEX "menu_items_shop_id_category_sort_order_idx" ON "menu_items"("shop_id", "category", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "menu_items_shop_id_id_key" ON "menu_items"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_items_shop_id_name_key" ON "menu_items"("shop_id", "name");

-- CreateIndex
CREATE INDEX "table_sessions_shop_id_table_id_status_idx" ON "table_sessions"("shop_id", "table_id", "status");

-- CreateIndex
CREATE INDEX "table_sessions_shop_id_paid_at_idx" ON "table_sessions"("shop_id", "paid_at");

-- CreateIndex
CREATE UNIQUE INDEX "table_sessions_shop_id_id_key" ON "table_sessions"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "table_sessions_shop_id_invoice_serial_key" ON "table_sessions"("shop_id", "invoice_serial");

-- CreateIndex
CREATE UNIQUE INDEX "orders_public_id_key" ON "orders"("public_id");

-- CreateIndex
CREATE INDEX "orders_shop_id_status_created_at_idx" ON "orders"("shop_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "orders_shop_id_session_id_idx" ON "orders"("shop_id", "session_id");

-- CreateIndex
CREATE INDEX "orders_shop_id_short_code_idx" ON "orders"("shop_id", "short_code");

-- CreateIndex
CREATE UNIQUE INDEX "orders_shop_id_id_key" ON "orders"("shop_id", "id");

-- CreateIndex
CREATE INDEX "order_items_shop_id_order_id_idx" ON "order_items"("shop_id", "order_id");

-- CreateIndex
CREATE INDEX "order_items_shop_id_item_id_idx" ON "order_items"("shop_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_shop_id_id_key" ON "order_items"("shop_id", "id");

-- CreateIndex
CREATE INDEX "order_events_shop_id_order_id_created_at_idx" ON "order_events"("shop_id", "order_id", "created_at");

-- CreateIndex
CREATE INDEX "order_events_shop_id_to_status_created_at_idx" ON "order_events"("shop_id", "to_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_events_shop_id_id_key" ON "order_events"("shop_id", "id");

-- CreateIndex
CREATE INDEX "subscriptions_shop_id_status_idx" ON "subscriptions"("shop_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_shop_id_id_key" ON "subscriptions"("shop_id", "id");

-- CreateIndex
CREATE INDEX "payments_shop_id_received_at_idx" ON "payments"("shop_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_shop_id_id_key" ON "payments"("shop_id", "id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tables" ADD CONSTRAINT "tables_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_shop_id_table_id_fkey" FOREIGN KEY ("shop_id", "table_id") REFERENCES "tables"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_shop_id_closed_by_fkey" FOREIGN KEY ("shop_id", "closed_by") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_session_id_fkey" FOREIGN KEY ("shop_id", "session_id") REFERENCES "table_sessions"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_table_id_fkey" FOREIGN KEY ("shop_id", "table_id") REFERENCES "tables"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_shop_id_item_id_fkey" FOREIGN KEY ("shop_id", "item_id") REFERENCES "menu_items"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_shop_id_actor_user_id_fkey" FOREIGN KEY ("shop_id", "actor_user_id") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_shop_id_device_id_fkey" FOREIGN KEY ("shop_id", "device_id") REFERENCES "devices"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_shop_id_subscription_id_fkey" FOREIGN KEY ("shop_id", "subscription_id") REFERENCES "subscriptions"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
