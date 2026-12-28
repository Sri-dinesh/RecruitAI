import { fetchWithAuth } from './apiClient';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (response: unknown) => void) => void;
    };
  }
}

export interface ApiPricingPlan {
  id: string;
  name: string;
  amount: number;
  currency: string;
  interval: string;
  candidate_quota: number;
  features: string[];
}

export interface RazorpayCheckoutOptions {
  planId: string;
  userName?: string;
  userEmail?: string;
  onSuccess?: (data: Record<string, unknown>) => void;
  onError?: (err: string) => void;
}

export async function fetchPaymentPlans(): Promise<ApiPricingPlan[] | null> {
  try {
    const res = await fetchWithAuth('/api/payments/plans', { method: 'GET' });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? (data as ApiPricingPlan[]) : null;
  } catch {
    return null;
  }
}

export function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve(false);
      return;
    }
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      script.remove();
      resolve(false);
    };
    document.body.appendChild(script);
  });
}

async function pollSubscriptionAfterVerifyDrop(
  expectedPlanId: string,
  previousSnapshot: { periodEnd: string | null; credits: number | null },
): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const res = await fetchWithAuth('/api/payments/status');
      if (!res.ok) continue;
      const status = (await res.json()) as Record<string, unknown>;
      const periodEnd =
        typeof status['current_period_end'] === 'string' ? status['current_period_end'] : null;
      const credits =
        typeof status['credits_remaining'] === 'number' ? status['credits_remaining'] : null;
      const changed =
        previousSnapshot.periodEnd === null ||
        periodEnd !== previousSnapshot.periodEnd ||
        (previousSnapshot.credits !== null &&
          credits !== null &&
          credits > previousSnapshot.credits);
      if (status['plan_id'] === expectedPlanId && status['status'] === 'active' && changed) {
        return status;
      }
    } catch {
      // continue retrying briefly
    }
  }
  return null;
}

let checkoutInFlight = false;

export async function openRazorpayCheckout({
  planId,
  userName = 'Recruiter',
  userEmail = '',
  onSuccess,
  onError,
}: RazorpayCheckoutOptions) {
  if (checkoutInFlight) {
    return;
  }
  checkoutInFlight = true;
  let paymentHandled = false;
  let lastFailureMessage: string | null = null;
  let previousSnapshot: { periodEnd: string | null; credits: number | null } = {
    periodEnd: null,
    credits: null,
  };

  const finishSuccess = (data: Record<string, unknown>) => {
    checkoutInFlight = false;
    onSuccess?.(data);
  };
  const finishError = (msg: string) => {
    checkoutInFlight = false;
    onError?.(msg);
  };

  try {
    // Best-effort snapshot so a network drop after charge can detect renewals of the same tier.
    try {
      const preStatus = await fetchWithAuth('/api/payments/status');
      if (preStatus.ok) {
        const snap = (await preStatus.json()) as Record<string, unknown>;
        previousSnapshot = {
          periodEnd:
            typeof snap['current_period_end'] === 'string' ? snap['current_period_end'] : null,
          credits:
            typeof snap['credits_remaining'] === 'number' ? snap['credits_remaining'] : null,
        };
      }
    } catch {
      // Non-fatal; fallback polling still runs.
    }

    // 1. Create authoritative order on the backend
    const orderRes = await fetchWithAuth('/api/payments/order', {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId }),
    });

    if (!orderRes.ok) {
      const err = (await orderRes.json().catch(() => ({}))) as { detail?: string };
      finishError(err.detail || 'Failed to initialize payment order.');
      return;
    }

    const orderData = (await orderRes.json()) as {
      order_id: string;
      amount: number;
      currency: string;
      key_id?: string | null;
      plan_id: string;
    };
    const { order_id, amount, currency, key_id } = orderData;
    const isMockOrder = Boolean(key_id?.includes('mock')) || order_id.startsWith('order_mock_');

    const verifyPayment = async (payload: {
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    }) => {
      if (
        !payload.razorpay_order_id ||
        !payload.razorpay_payment_id ||
        !payload.razorpay_signature
      ) {
        finishError('Incomplete payment confirmation received from Razorpay.');
        return;
      }

      try {
        const verifyRes = await fetchWithAuth('/api/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            razorpay_order_id: payload.razorpay_order_id,
            razorpay_payment_id: payload.razorpay_payment_id,
            razorpay_signature: payload.razorpay_signature,
            plan_id: planId,
          }),
        });

        if (!verifyRes.ok) {
          const verifyErr = (await verifyRes.json().catch(() => ({}))) as { detail?: string };
          finishError(verifyErr.detail || 'Payment verification failed.');
          return;
        }

        const verifiedData = (await verifyRes.json()) as Record<string, unknown>;
        finishSuccess(verifiedData);
      } catch {
        // Network drop after charge: give webhook a brief chance to reconcile.
        const reconciled = await pollSubscriptionAfterVerifyDrop(planId, previousSnapshot);
        if (reconciled) {
          finishSuccess(reconciled);
          return;
        }
        finishError(
          'Payment confirmation is taking longer than expected. If you were charged, your plan will activate automatically once Razorpay confirms.',
        );
      }
    };

    // Development-only sandbox order path (backend never emits mock orders in production).
    if (isMockOrder) {
      const confirmed = window.confirm(
        `[Development Sandbox Checkout]\nSimulate payment for ${planId.toUpperCase()} (₹${(amount / 100).toLocaleString('en-IN')})?`,
      );
      if (confirmed) {
        paymentHandled = true;
        await verifyPayment({
          razorpay_order_id: order_id,
          razorpay_payment_id: `pay_mock_${Date.now()}`,
          razorpay_signature: 'mock_valid_signature',
        });
      } else {
        finishError('Checkout cancelled.');
      }
      return;
    }

    if (!key_id) {
      finishError('Payment gateway is missing a public key configuration.');
      return;
    }

    const isScriptLoaded = await loadRazorpayScript();
    if (!isScriptLoaded || typeof window === 'undefined' || !window.Razorpay) {
      finishError('Failed to load Razorpay payment gateway SDK. Please check your internet connection.');
      return;
    }

    const isPublicHttpsOrigin =
      window.location.protocol === 'https:' &&
      !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);

    const rzpOptions: Record<string, unknown> = {
      key: key_id,
      amount,
      currency: currency || 'INR',
      name: 'RecruitAI',
      description: `Subscription Upgrade (${planId.toUpperCase()})`,
      // Avoid Chromium Private Network Access / loopback CORS errors when Razorpay's
      // HTTPS iframe tries to load http://localhost/icon.png during local development.
      ...(isPublicHttpsOrigin ? { image: `${window.location.origin}/icon.png` } : {}),
      order_id,
      retry: { enabled: true, max_count: 3 },
      handler: (response: {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }) => {
        paymentHandled = true;
        void verifyPayment(response);
      },
      prefill: {
        name: userName,
        email: userEmail,
      },
      theme: {
        color: '#1B2A4A',
      },
      modal: {
        ondismiss: () => {
          // Never overwrite an in-flight/completed handler callback on slow mobile connections.
          if (!paymentHandled) {
            finishError(lastFailureMessage || 'Checkout dismissed by user.');
          }
        },
      },
    };

    const rzp = new window.Razorpay(rzpOptions);
    rzp.on('payment.failed', (failure: unknown) => {
      if (paymentHandled) return;
      const errObj =
        failure && typeof failure === 'object' && 'error' in failure
          ? (failure as { error?: { description?: string } }).error
          : undefined;
      // Preserve the lock and modal while Razorpay allows in-modal retries; report on dismiss.
      lastFailureMessage =
        errObj?.description || 'Payment failed. Please try another payment method.';
    });
    rzp.open();
  } catch (err) {
    finishError(err instanceof Error ? err.message : 'Unexpected payment error occurred.');
  }
}
