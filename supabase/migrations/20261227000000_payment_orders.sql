-- Authoritative payment orders table & permanent uniqueness constraints
-- for Razorpay one-time prepaid orders.

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  plan_id text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR',
  razorpay_order_id text NOT NULL UNIQUE,
  razorpay_payment_id text UNIQUE,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'refunded')),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_id ON public.payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON public.payment_orders(status);

-- Permanent replay guard on subscriptions (partial unique index where payment id is present).
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_razorpay_payment_id
  ON public.subscriptions(razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;

-- Row-Level Security: tenants may read their own orders; writes happen via service role.
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'payment_orders'
      AND policyname = 'Users can view own payment orders'
  ) THEN
    CREATE POLICY "Users can view own payment orders"
      ON public.payment_orders
      FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
END $$;
