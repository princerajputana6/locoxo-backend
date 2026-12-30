// WhatsApp order-confirmation via MSG91.
//
// Sends an approved WhatsApp template to the CUSTOMER and (optionally) to the
// Locoxo admin/owner number whenever an order is confirmed — COD placed, or an
// online payment (Stripe/Razorpay/Cashfree) verified. It NEVER throws: order
// placement must never fail because a notification could not be sent.
//
// Activation env (otherwise it logs and no-ops — safe to deploy unconfigured):
//   MSG91_AUTH_KEY, MSG91_WA_INTEGRATED_NUMBER        (shared with OTP service)
//   MSG91_WA_ORDER_TEMPLATE_NAME                       (approved order template)
// Optional:
//   MSG91_WA_ORDER_TEMPLATE_LANG        (default 'en')
//   MSG91_WA_ORDER_TEMPLATE_NAMESPACE
//   MSG91_ORDER_NOTIFY_NUMBER           (Locoxo admin number to also alert; must
//                                        differ from the integrated/sender number)
//
// Template variable contract — create the MSG91 template with EXACTLY these four
// body variables, in this order:
//   {{1}} customer name   {{2}} order number   {{3}} amount   {{4}} payment method
import { normalisePhone } from './msg91Service.js'

const MSG91_URL = 'https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/'

const digits = (s) => String(s || '').replace(/\D/g, '')

const isConfigured = () =>
    !!(process.env.MSG91_AUTH_KEY &&
       process.env.MSG91_WA_INTEGRATED_NUMBER &&
       process.env.MSG91_WA_ORDER_TEMPLATE_NAME)

// Map the order onto the four approved template body variables.
const buildComponents = (order) => {
    const name = order.address?.name || 'Customer'
    const orderNo = order.orderNumber || String(order._id || '')
    const amount = `₹${Number(order.amount || 0).toLocaleString('en-IN')}`
    const pay = String(order.paymentMethod || '').toUpperCase() === 'COD' ? 'Cash on Delivery' : 'Prepaid'
    return {
        body_1: { type: 'text', value: String(name) },
        body_2: { type: 'text', value: String(orderNo) },
        body_3: { type: 'text', value: amount },
        body_4: { type: 'text', value: pay },
    }
}

// Customer number + optional Locoxo admin number, de-duped, never the sender.
const recipientsFor = (order) => {
    const sender = digits(process.env.MSG91_WA_INTEGRATED_NUMBER)
    const out = []
    const push = (raw) => {
        const n = digits(normalisePhone(raw))
        if (n && n.length >= 11 && n !== sender && !out.includes(n)) out.push(n)
    }
    push(order.address?.phone || order.manualContact)   // customer
    push(process.env.MSG91_ORDER_NOTIFY_NUMBER)         // Locoxo admin/owner
    return out
}

const sendTemplate = async (recipients, components) => {
    const template = {
        name: process.env.MSG91_WA_ORDER_TEMPLATE_NAME,
        language: { code: process.env.MSG91_WA_ORDER_TEMPLATE_LANG || 'en', policy: 'deterministic' },
        to_and_components: recipients.map((to) => ({ to: [to], components })),
    }
    if (process.env.MSG91_WA_ORDER_TEMPLATE_NAMESPACE) template.namespace = process.env.MSG91_WA_ORDER_TEMPLATE_NAMESPACE

    const res = await fetch(MSG91_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', accept: 'application/json', authkey: process.env.MSG91_AUTH_KEY },
        body: JSON.stringify({
            integrated_number: digits(process.env.MSG91_WA_INTEGRATED_NUMBER),
            content_type: 'template',
            payload: { messaging_product: 'whatsapp', type: 'template', template },
        }),
    })
    const text = await res.text()
    let body; try { body = JSON.parse(text) } catch { body = { raw: text } }
    if (!res.ok || body.hasError || body.status === 'fail' || body.type === 'error') {
        throw new Error(`MSG91 order WhatsApp failed: HTTP ${res.status} ${text.slice(0, 300)}`)
    }
    return body
}

// Send the order confirmation once. Idempotent (order.confirmationSent), fire-and-
// forget safe, and silent-but-logged when unconfigured or on any error.
export const sendOrderConfirmation = async (order) => {
    try {
        if (!order || order.confirmationSent) return
        if (!isConfigured()) {
            console.warn('[orderNotify] WhatsApp order confirmation not configured (set MSG91_WA_ORDER_TEMPLATE_NAME) — skipping')
            return
        }
        const recipients = recipientsFor(order)
        if (!recipients.length) {
            console.warn('[orderNotify] no valid recipient for order', order.orderNumber)
            return
        }
        await sendTemplate(recipients, buildComponents(order))
        order.confirmationSent = true
        if (typeof order.save === 'function') await order.save()
        console.log('[orderNotify] confirmation sent for', order.orderNumber, '→', recipients.join(', '))
    } catch (e) {
        console.error('[orderNotify] order confirmation error:', e.message)
    }
}

export default { sendOrderConfirmation }
