const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-webhook-timestamp, x-webhook-signature',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

type JsonRecord = Record<string, unknown>;

class SupplierOrderPendingError extends Error {
  constructor(message: string, readonly orderId: string | null = null) {
    super(message);
    this.name = 'SupplierOrderPendingError';
  }
}

class OrderPersistenceError extends Error {
  constructor(readonly orderId: string) {
    super('Duffel created a test order, but Supabase could not save its status.');
    this.name = 'OrderPersistenceError';
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: JsonRecord, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function bytesToHex(value: ArrayBuffer) {
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function safeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

async function verifySignature(timestamp: string, rawBody: string, header: string, secret: string) {
  const timestampSeconds = Number(timestamp);
  if (!Number.isInteger(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > 300) return false;
  const signature = header.split(',').map((part) => part.trim()).find((part) => part.startsWith('v1='));
  if (!signature) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const expected = bytesToHex(await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  ));
  return safeEqual(signature.slice(3).toLowerCase(), expected);
}

async function readJson(response: Response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function supabaseRequest(path: string, serviceKey: string, init: RequestInit = {}) {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) throw new Error('Supabase URL is missing.');
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
    signal: init.signal ?? AbortSignal.timeout(10_000),
  });
}

async function getSubyPayment(paymentId: string, apiKey: string) {
  const response = await fetch(`https://api.beta.suby.fi/v3/payments/${encodeURIComponent(paymentId)}`, {
    headers: { 'X-Suby-Api-Key': apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response);
  if (!response.ok || !isRecord(payload)) {
    console.error('Suby payment verification failed:', response.status);
    throw new Error('Suby payment could not be verified server-side.');
  }
  return isRecord(payload.data) ? payload.data : payload;
}

function getString(record: JsonRecord, ...keys: string[]) {
  for (const key of keys) if (typeof record[key] === 'string') return record[key] as string;
  return null;
}

function paymentAmountCents(payment: JsonRecord) {
  const grossAmount = payment.grossAmountCents ?? payment.gross_amount_cents;
  if (typeof grossAmount === 'number' && Number.isSafeInteger(grossAmount)) return grossAmount;
  const priceCents = payment.priceCents ?? payment.price_cents;
  if (typeof priceCents === 'string' && /^[1-9]\d*$/.test(priceCents)) {
    const amount = Number(priceCents);
    return Number.isSafeInteger(amount) ? amount : null;
  }
  return null;
}

async function finalizeOrder(
  bookingId: string,
  serviceKey: string,
  duffelToken: string,
) {
  const bookingResponse = await supabaseRequest(
    `bookings?select=id,user_id,provider_offer_id,provider_mode,reservation_idempotency_key,status,origin_iata,destination_iata,total_amount,currency&id=eq.${encodeURIComponent(bookingId)}&limit=1`,
    serviceKey,
  );
  const bookings = await readJson(bookingResponse);
  const booking = Array.isArray(bookings) && isRecord(bookings[0]) ? bookings[0] : null;
  if (!booking || booking.provider_mode !== 'test' || typeof booking.provider_offer_id !== 'string') {
    throw new Error('The test booking record is missing or is not eligible for reservation.');
  }
  if (booking.status === 'confirmed') return;

  const passengersResponse = await supabaseRequest(
    `passengers?select=first_name,last_name,date_of_birth,email,phone,title,gender,provider_passenger_id&booking_id=eq.${encodeURIComponent(bookingId)}&order=created_at.asc`,
    serviceKey,
  );
  const passengerRows = await readJson(passengersResponse);
  if (!Array.isArray(passengerRows) || passengerRows.length < 1) {
    throw new Error('No passenger records are attached to the paid test booking.');
  }
  const passengers = passengerRows.map((passenger) => {
    if (!isRecord(passenger) || typeof passenger.provider_passenger_id !== 'string') {
      throw new Error('A provider passenger reference is missing.');
    }
    return {
      id: passenger.provider_passenger_id,
      given_name: passenger.first_name,
      family_name: passenger.last_name,
      born_on: passenger.date_of_birth,
      title: passenger.title,
      gender: passenger.gender,
      email: passenger.email,
      phone_number: passenger.phone,
    };
  });

  const offerResponse = await fetch(
    `https://api.duffel.com/air/offers/${encodeURIComponent(booking.provider_offer_id)}`,
    {
      headers: { Authorization: `Bearer ${duffelToken}`, 'Duffel-Version': 'v2', Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    },
  );
  const offerPayload = await readJson(offerResponse);
  const offer = isRecord(offerPayload) && isRecord(offerPayload.data) ? offerPayload.data : null;
  if (!offerResponse.ok || !offer || offer.live_mode !== false
    || offer.total_amount !== booking.total_amount || offer.total_currency !== booking.currency) {
    throw new Error('The Duffel test offer changed or expired after payment.');
  }

  const orderRequest = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${duffelToken}`,
      'Duffel-Version': 'v2',
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': String(booking.reservation_idempotency_key),
    },
    body: JSON.stringify({
      data: {
        selected_offers: [booking.provider_offer_id],
        passengers,
        payments: [{
          type: 'balance',
          currency: booking.currency,
          amount: booking.total_amount,
        }],
      },
    }),
  };
  let orderResponse: Response | null = null;
  let priorAttemptUncertain = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      orderResponse = await fetch('https://api.duffel.com/air/orders', {
        ...orderRequest,
        signal: AbortSignal.timeout(12_000),
      });
      if (orderResponse.ok || orderResponse.status < 500) break;
      priorAttemptUncertain = true;
    } catch (error) {
      priorAttemptUncertain = true;
      if (attempt === 1) {
        throw new SupplierOrderPendingError(
          `Duffel order status is uncertain after a network error (${error instanceof Error ? error.name : 'unknown'}).`,
        );
      }
    }
  }
  if (!orderResponse) throw new SupplierOrderPendingError('Duffel order status could not be confirmed.');
  const orderPayload = await readJson(orderResponse);
  const order = isRecord(orderPayload) && isRecord(orderPayload.data) ? orderPayload.data : null;
  if (!orderResponse.ok) {
    const providerError = isRecord(orderPayload) && Array.isArray(orderPayload.errors)
      ? orderPayload.errors[0]
      : null;
    const reason = isRecord(providerError) && typeof providerError.message === 'string'
      ? providerError.message
      : 'Duffel could not create the sandbox reservation.';
    if (priorAttemptUncertain || orderResponse.status >= 500 || [408, 409, 425, 429].includes(orderResponse.status)) {
      throw new SupplierOrderPendingError(reason);
    }
    throw new Error(reason);
  }
  if (!order || typeof order.id !== 'string') {
    throw new SupplierOrderPendingError('Duffel returned an incomplete order response.');
  }
  const paymentStatus = isRecord(order.payment_status) ? order.payment_status : null;
  if (order.live_mode !== false
    || order.offer_id !== booking.provider_offer_id
    || typeof order.booking_reference !== 'string'
    || !paymentStatus || paymentStatus.awaiting_payment !== false) {
    throw new SupplierOrderPendingError('Duffel created an order that is not yet confirmed for the selected test offer.', order.id);
  }

  const updateResponse = await supabaseRequest(
    `bookings?id=eq.${encodeURIComponent(bookingId)}&provider_mode=eq.test`,
    serviceKey,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        provider_booking_id: order.id,
        booking_reference: typeof order.booking_reference === 'string' ? order.booking_reference : null,
        status: 'confirmed',
        payment_status: 'succeeded',
        ticket_status: 'not_issued',
        reservation_error: null,
      }),
    },
  );
  if (!updateResponse.ok) throw new OrderPersistenceError(order.id);

  const auditResponse = await supabaseRequest('audit_logs', serviceKey, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      actor_id: booking.user_id,
      action: 'duffel_test_order_created',
      entity_type: 'booking',
      entity_id: bookingId,
      details: { provider_order_id: order.id, ticket_status: 'not_issued', mode: 'test' },
    }),
  });
  if (!auditResponse.ok) console.error('Duffel test order audit log could not be saved:', auditResponse.status);
}

async function markFailedPayment(
  bookingId: string,
  paymentId: string,
  eventId: string,
  serviceKey: string,
) {
  const paymentUpdate = await supabaseRequest(`payments?id=eq.${encodeURIComponent(paymentId)}`, serviceKey, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status: 'failed', provider_event_id: eventId }),
  });
  const bookingUpdate = await supabaseRequest(`bookings?id=eq.${encodeURIComponent(bookingId)}`, serviceKey, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status: 'failed', payment_status: 'failed' }),
  });
  if (!paymentUpdate.ok || !bookingUpdate.ok) throw new Error('Verified failed-payment status could not be saved.');
}

async function refundSandboxPayment(
  providerPaymentId: string,
  internalPaymentId: string,
  bookingId: string,
  serviceKey: string,
  apiKey: string,
) {
  const response = await fetch(`https://api.beta.suby.fi/v3/payments/${encodeURIComponent(providerPaymentId)}/refund`, {
    method: 'POST',
    headers: {
      'X-Suby-Api-Key': apiKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': `flight-refund-${internalPaymentId}`,
    },
    body: JSON.stringify({ reason: 'Duffel sandbox order creation failed.' }),
    signal: AbortSignal.timeout(8_000),
  });
  const payload = await readJson(response);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const refund = data && isRecord(data.refund) ? data.refund : null;
  if (!response.ok || !refund) {
    console.error('Suby sandbox refund request failed:', response.status);
    throw new Error('The sandbox refund request could not be verified.');
  }
  const paymentStatusAfter = typeof refund.paymentStatusAfter === 'string'
    ? refund.paymentStatusAfter.toLowerCase()
    : '';
  if (refund.status === 'SUCCEEDED' && paymentStatusAfter === 'refunded') {
    const paymentUpdate = await supabaseRequest(`payments?id=eq.${encodeURIComponent(internalPaymentId)}`, serviceKey, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'refunded' }),
    });
    const bookingUpdate = await supabaseRequest(`bookings?id=eq.${encodeURIComponent(bookingId)}`, serviceKey, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ payment_status: 'refunded' }),
    });
    if (!paymentUpdate.ok || !bookingUpdate.ok) throw new Error('The refund succeeded, but Supabase could not save its verified status.');
    return 'refunded';
  }
  if (refund.status === 'PENDING') return 'pending';
  throw new Error('Suby did not confirm the sandbox refund.');
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST for Suby webhooks.' }, 405);

  const secret = Deno.env.get('SUBY_WEBHOOK_SECRET');
  const apiKey = Deno.env.get('SUBY_API_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const duffelToken = Deno.env.get('DUFFEL_ACCESS_TOKEN');
  if (!secret || !apiKey?.startsWith('sk_sandbox_') || !serviceKey || !duffelToken?.startsWith('duffel_test_')) {
    console.error('Suby webhook sandbox configuration is incomplete.');
    return jsonResponse({ error: 'Webhook sandbox configuration is incomplete.' }, 503);
  }

  const timestamp = request.headers.get('X-Webhook-Timestamp') ?? '';
  const signature = request.headers.get('X-Webhook-Signature') ?? '';
  const rawBody = await request.text();
  try {
    if (!await verifySignature(timestamp, rawBody, signature, secret)) {
      return jsonResponse({ error: 'Invalid or expired webhook signature.' }, 401);
    }
    const event: unknown = JSON.parse(rawBody);
    if (!isRecord(event) || typeof event.id !== 'string' || typeof event.type !== 'string' || !isRecord(event.data)) {
      return jsonResponse({ error: 'Invalid Suby event payload.' }, 400);
    }
    if (event.livemode !== false) return jsonResponse({ error: 'Only Suby sandbox events are accepted.' }, 400);
    if (!['payment.succeeded', 'payment.failed', 'payment.refunded', 'payment.partially_refunded'].includes(event.type)) {
      return jsonResponse({ received: true });
    }
    const paymentId = getString(event.data, 'id', 'paymentId', 'payment_id');
    if (!paymentId) return jsonResponse({ error: 'Suby event is missing its payment reference.' }, 400);

    const payment = await getSubyPayment(paymentId, apiKey);
    const metadata = isRecord(payment.metadata)
      ? payment.metadata
      : isRecord(event.data.metadata)
        ? event.data.metadata
        : {};
    const bookingId = getString(metadata, 'bookingId', 'booking_id');
    const internalPaymentId = getString(metadata, 'paymentId', 'payment_id');
    if (!bookingId || !internalPaymentId) {
      console.error('Verified Suby payment has no internal booking metadata.');
      return jsonResponse({ error: 'Payment metadata could not be matched to a booking.' }, 400);
    }

    const paymentResponse = await supabaseRequest(
      `payments?select=id,booking_id,status,amount,currency,provider_event_id&provider=eq.suby&id=eq.${encodeURIComponent(internalPaymentId)}&booking_id=eq.${encodeURIComponent(bookingId)}&limit=1`,
      serviceKey,
    );
    const paymentRows = await readJson(paymentResponse);
    const storedPayment = Array.isArray(paymentRows) && isRecord(paymentRows[0]) ? paymentRows[0] : null;
    if (!storedPayment || storedPayment.booking_id !== bookingId) {
      console.error('Verified Suby payment did not match an internal transaction.');
      return jsonResponse({ error: 'Payment does not match a known booking.' }, 400);
    }
    const amountCents = paymentAmountCents(payment);
    const storedAmountCents = typeof storedPayment.amount === 'string' || typeof storedPayment.amount === 'number'
      ? Math.round(Number(storedPayment.amount) * 100)
      : null;
    if (amountCents === null || amountCents !== storedAmountCents || payment.currency !== storedPayment.currency) {
      console.error('Suby payment amount or currency did not match the stored booking.');
      return jsonResponse({ error: 'Verified payment amount or currency does not match the booking.' }, 400);
    }

    const providerStatus = typeof payment.status === 'string' ? payment.status.toLowerCase() : '';
    if (event.type === 'payment.failed') {
      if (!['failed', 'declined', 'cancelled'].includes(providerStatus)) {
        return jsonResponse({ error: 'Suby has not verified this payment as failed.' }, 409);
      }
      await markFailedPayment(bookingId, internalPaymentId, event.id, serviceKey);
      return jsonResponse({ received: true });
    }
    if (event.type === 'payment.refunded' || event.type === 'payment.partially_refunded') {
      const refundStatus = typeof payment.status === 'string' ? payment.status.toLowerCase() : '';
      const expectedStatus = event.type === 'payment.refunded' ? 'refunded' : 'partially_refunded';
      if (refundStatus !== expectedStatus) {
        return jsonResponse({ error: 'Suby has not verified the reported refund status.' }, 409);
      }
      const paymentUpdate = await supabaseRequest(
        `payments?id=eq.${encodeURIComponent(internalPaymentId)}&booking_id=eq.${encodeURIComponent(bookingId)}`,
        serviceKey,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status: expectedStatus, provider_payment_id: paymentId }),
        },
      );
      const bookingUpdate = await supabaseRequest(
        `bookings?id=eq.${encodeURIComponent(bookingId)}`,
        serviceKey,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ payment_status: expectedStatus }),
        },
      );
      if (!paymentUpdate.ok || !bookingUpdate.ok) return jsonResponse({ error: 'Verified refund status could not be saved.' }, 500);
      return jsonResponse({ received: true });
    }
    if (!['succeeded', 'completed'].includes(providerStatus)) {
      return jsonResponse({ error: 'Suby has not verified this payment as successful.' }, 409);
    }
    if (payment.rail !== 'card') return jsonResponse({ error: 'Only verified card payments can continue to a Duffel test order.' }, 409);

    const paymentUpdate = await supabaseRequest(
      `payments?id=eq.${encodeURIComponent(internalPaymentId)}&booking_id=eq.${encodeURIComponent(bookingId)}`,
      serviceKey,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: 'succeeded',
          provider_payment_id: paymentId,
          provider_event_id: event.id,
          paid_at: typeof payment.paidAt === 'string' ? payment.paidAt : new Date().toISOString(),
        }),
      },
    );
    if (!paymentUpdate.ok) {
      console.error('Could not persist verified Suby payment:', paymentUpdate.status);
      return jsonResponse({ error: 'Verified payment status could not be saved.' }, 500);
    }
    const bookingUpdate = await supabaseRequest(
      `bookings?id=eq.${encodeURIComponent(bookingId)}`,
      serviceKey,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ payment_status: 'succeeded', ticket_status: 'pending' }),
      },
    );
    if (!bookingUpdate.ok) return jsonResponse({ error: 'Verified payment could not be linked to its booking.' }, 500);

    const background = (async () => {
      try {
        await finalizeOrder(bookingId, serviceKey, duffelToken);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Duffel test reservation failed.';
        console.error('Duffel test order finalization failed:', message);
        if (error instanceof SupplierOrderPendingError || error instanceof OrderPersistenceError) {
          const pendingOrderId = error.orderId;
          try {
            if (error instanceof OrderPersistenceError) {
              const currentResponse = await supabaseRequest(
                `bookings?select=status,provider_booking_id&id=eq.${encodeURIComponent(bookingId)}&provider_mode=eq.test&limit=1`,
                serviceKey,
              );
              const currentRows = await readJson(currentResponse);
              const currentBooking = Array.isArray(currentRows) && isRecord(currentRows[0]) ? currentRows[0] : null;
              if (currentBooking?.status === 'confirmed' && currentBooking.provider_booking_id === pendingOrderId) {
                const auditResponse = await supabaseRequest('audit_logs', serviceKey, {
                  method: 'POST',
                  headers: { Prefer: 'return=minimal' },
                  body: JSON.stringify({
                    action: 'duffel_test_order_confirmed_after_write_retry',
                    entity_type: 'booking',
                    entity_id: bookingId,
                    details: { provider_order_id: pendingOrderId, mode: 'test' },
                  }),
                });
                if (!auditResponse.ok) console.error('Confirmed Duffel test order audit log could not be saved:', auditResponse.status);
                return;
              }
            }

            let pendingResponse: Response | null = null;
            for (let attempt = 0; attempt < 2; attempt += 1) {
              try {
                pendingResponse = await supabaseRequest(`bookings?id=eq.${encodeURIComponent(bookingId)}&provider_mode=eq.test`, serviceKey, {
                  method: 'PATCH',
                  headers: { Prefer: 'return=minimal' },
                  body: JSON.stringify({
                    status: 'pending',
                    payment_status: 'succeeded',
                    ticket_status: 'pending',
                    provider_booking_id: pendingOrderId,
                    reservation_error: message.slice(0, 500),
                  }),
                });
                if (pendingResponse.ok || pendingResponse.status < 500) break;
              } catch (persistError) {
                if (attempt === 1) throw persistError;
              }
              await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (!pendingResponse?.ok) {
              console.error('Pending Duffel test order status could not be saved:', pendingResponse?.status ?? 'network error');
            }
            const auditResponse = await supabaseRequest('audit_logs', serviceKey, {
              method: 'POST',
              headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({
                action: 'duffel_test_order_pending_reconciliation',
                entity_type: 'booking',
                entity_id: bookingId,
                details: { provider_order_id: pendingOrderId, error: message.slice(0, 500), mode: 'test' },
              }),
            });
            if (!auditResponse.ok) console.error('Pending Duffel test order audit log could not be saved:', auditResponse.status);
          } catch (persistError) {
            console.error('Pending Duffel test order reconciliation requires manual review:', persistError instanceof Error ? persistError.message : 'Unknown database error');
          }
          return;
        }
        await supabaseRequest(`bookings?id=eq.${encodeURIComponent(bookingId)}&provider_mode=eq.test`, serviceKey, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            status: 'failed',
            payment_status: 'succeeded',
            ticket_status: 'failed',
            reservation_error: message.slice(0, 500),
          }),
        });
        await supabaseRequest('audit_logs', serviceKey, {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            action: 'duffel_test_order_failed',
            entity_type: 'booking',
            entity_id: bookingId,
            details: { error: message.slice(0, 500), mode: 'test' },
          }),
        });
        try {
          const refundStatus = await refundSandboxPayment(paymentId, internalPaymentId, bookingId, serviceKey, apiKey);
          if (refundStatus === 'pending') {
            await supabaseRequest(`bookings?id=eq.${encodeURIComponent(bookingId)}`, serviceKey, {
              method: 'PATCH',
              headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({ reservation_error: `${message.slice(0, 420)} Sandbox refund is pending Suby confirmation.` }),
            });
          }
        } catch (refundError) {
          console.error('Duffel failure sandbox refund requires follow-up:', refundError instanceof Error ? refundError.message : 'Unknown refund error');
          await supabaseRequest('audit_logs', serviceKey, {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              action: 'suby_test_refund_requires_follow_up',
              entity_type: 'booking',
              entity_id: bookingId,
              details: { error: refundError instanceof Error ? refundError.message : 'Unknown refund error', mode: 'test' },
            }),
          });
        }
      }
    })();
    const runtime = (globalThis as typeof globalThis & {
      EdgeRuntime?: { waitUntil: (promise: Promise<unknown>) => void };
    }).EdgeRuntime;
    if (runtime && typeof runtime.waitUntil === 'function') {
      runtime.waitUntil(background);
    } else {
      await background;
    }
    return jsonResponse({ received: true });
  } catch (error) {
    console.error('Suby webhook processing failed:', error instanceof Error ? error.message : 'Unknown error');
    return jsonResponse({ error: 'Suby event could not be processed. Check the webhook logs.' }, 500);
  }
});
