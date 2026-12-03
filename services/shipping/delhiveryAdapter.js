/**
 * Delhivery (One API) adapter.
 *
 * Implements the ShippingAdapter interface consumed via services/shipping/index.js
 * → getAdapter(). Delhivery is a single carrier, so "ship" creates the order AND
 * returns a waybill (AWB) + label in one step — no separate courier allocation.
 *
 * Auth: a dashboard API token sent as `Authorization: Token <token>` on every call.
 *
 * Endpoints (base https://track.delhivery.com):
 *   Serviceability   GET  /c/api/pin-codes/json/?filter_codes=<pin>
 *   Create warehouse POST /api/backend/clientwarehouse/create/      (JSON)
 *   Manifest/create  POST /api/cmu/create.json                      (form: format=json&data=…)
 *   Packing slip     GET  /api/p/packing_slip?wbns=<awb>&pdf=true
 *   Tracking         GET  /api/v1/packages/json/?waybill=<awb[,awb]>
 *   Cancel/edit      POST /api/p/edit                               (JSON)
 *   Pickup request   POST /fm/request/new/                          (JSON)
 *
 * Required env:  DELHIVERY_API_KEY
 * Optional env:  DELHIVERY_BASE_URL, DELHIVERY_PICKUP_NAME,
 *                DELHIVERY_DEFAULT_WEIGHT (kg), DELHIVERY_DEFAULT_LENGTH/BREADTH/HEIGHT (cm)
 */

import company from '../../config/company.js'
import { getAdminSettings } from '../../models/adminSettingsModel.js'

const BASE_URL = (process.env.DELHIVERY_BASE_URL || 'https://track.delhivery.com').replace(/\/+$/, '')
const API_KEY = (process.env.DELHIVERY_API_KEY || '').trim()

const isConfigured = () => Boolean(API_KEY)

const authHeader = () => {
    if (!API_KEY) throw new Error('Delhivery is not configured — set DELHIVERY_API_KEY in the backend .env (create a token from the Delhivery dashboard → Settings → API Setup)')
    return `Token ${API_KEY}`
}

const phone10 = (p) => String(p || '').replace(/\D/g, '').slice(-10)

// GET JSON with the auth header.
const get = async (path) => {
    const res = await fetch(`${BASE_URL}${path}`, { headers: { Authorization: authHeader(), Accept: 'application/json' } })
    const text = await res.text()
    let data = {}
    try { data = JSON.parse(text) } catch { /* non-JSON (e.g. an HTML login page) */ }
    if (!res.ok) throw new Error(`Delhivery ${path}: ${data.rmk || data.message || `HTTP ${res.status}`}`)
    return data
}

// POST JSON.
const postJson = async (path, body) => {
    const res = await fetch(`${BASE_URL}${path}`, {
        method: 'POST',
        headers: { Authorization: authHeader(), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`Delhivery ${path}: ${data.rmk || data.message || (data.error && JSON.stringify(data.error)) || `HTTP ${res.status}`}`)
    return data
}

// POST form-encoded (the create/manifest API).
const postForm = async (path, fields) => {
    const body = Object.entries(fields).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
    const res = await fetch(`${BASE_URL}${path}`, {
        method: 'POST',
        headers: { Authorization: authHeader(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
}

// ── Status mapping ───────────────────────────────────────────────────────────
// Collapse Delhivery scan/status text into our shipment enum.
export const mapDelhiveryStatus = (raw) => {
    const s = String(raw || '').toLowerCase().trim()
    if (!s) return null
    if (/delivered/.test(s) && !/rto|undelivered|not.?delivered/.test(s)) return 'delivered'
    if (/rto|return/.test(s)) return 'returned'
    if (/out.?for.?delivery|ofd\b/.test(s)) return 'out_for_delivery'
    if (/picked.?up|pickup.?(done|complete)/.test(s)) return 'picked_up'
    if (/manifest|not.?picked|pickup.?(scheduled|pending|awaited)|waybill|order.?placed|data.?received/.test(s)) return 'label_generated'
    if (/in.?transit|dispatch|in-?scan|out-?scan|added.?to.?bag|bagged|received.?at|reached|shipped|facility/.test(s)) return 'in_transit'
    if (/cancel/.test(s)) return 'cancelled'
    if (/lost|damaged/.test(s)) return 'failed'
    if (/pending|undelivered|ndr|consignee|reattempt/.test(s)) return 'in_transit' // failed attempt, still moving
    return null
}

const parseDimensions = (dims) => {
    const nums = String(dims || '').match(/[\d.]+/g)?.map(Number).filter((n) => n > 0) || []
    return {
        length: nums[0] || Number(process.env.DELHIVERY_DEFAULT_LENGTH) || 30,
        breadth: nums[1] || Number(process.env.DELHIVERY_DEFAULT_BREADTH) || 25,
        height: nums[2] || Number(process.env.DELHIVERY_DEFAULT_HEIGHT) || 5,
    }
}

const fmtDate = (d) => {
    const dt = d ? new Date(d) : new Date()
    const p = (n) => String(n).padStart(2, '0')
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`
}

// Resolve the registered pickup location (env override wins, else adminSettings).
// For Delhivery the warehouse "name" IS the pickup_location identifier.
export const getWarehouseConfig = async () => {
    if (process.env.DELHIVERY_PICKUP_NAME) {
        return { warehouseId: process.env.DELHIVERY_PICKUP_NAME, pickupLocation: process.env.DELHIVERY_PICKUP_NAME }
    }
    try {
        const settings = await getAdminSettings()
        const s = settings?.shipping
        if (s?.pickupLocation || s?.warehouseId) {
            return { warehouseId: s.warehouseId || s.pickupLocation, pickupLocation: s.pickupLocation || s.warehouseId }
        }
    } catch { /* settings unavailable */ }
    return null
}

// Fetch the shipping-label (packing slip) PDF link for a waybill. Best-effort.
const fetchLabelUrl = async (waybill) => {
    try {
        const data = await get(`/api/p/packing_slip?wbns=${encodeURIComponent(waybill)}&pdf=true`)
        return data?.packages?.[0]?.pdf_download_link || null
    } catch { return null }
}

// ── Adapter ──────────────────────────────────────────────────────────────────
const delhiveryAdapter = {
    name: 'delhivery',
    isConfigured,
    getWarehouseConfig,

    /** Create a forward Delhivery shipment → returns the waybill (AWB) + label. */
    async createShipment(order, opts = {}) {
        const wh = await getWarehouseConfig()
        if (!wh) throw new Error('No Delhivery pickup location configured — create one from Admin → Orders → Shipping first')

        const a = order.address || {}
        const isCOD = String(order.paymentMethod || '').toUpperCase() === 'COD'
        const payable = Number(order.amount) || Number(order.subtotal) || 0
        const weightKg = Number(opts.weight ?? order.delivery?.weight) || Number(process.env.DELHIVERY_DEFAULT_WEIGHT) || 0.5
        const grams = Math.max(50, Math.round(weightKg * 1000))
        const dims = parseDimensions(opts.dimensions ?? order.delivery?.dimensions)
        const qty = (order.items || []).reduce((s, it) => s + (Number(it.quantity) || 1), 0) || 1
        const desc = (order.items || []).map((it) => it.name).filter(Boolean).join(', ').slice(0, 250) || 'Apparel'

        const shipment = {
            name: a.name || 'Customer',
            add: [a.addressLine1, a.addressLine2].filter(Boolean).join(', '),
            pin: String(a.pincode || ''),
            city: a.city || '',
            state: a.state || '',
            country: a.country || 'India',
            phone: phone10(a.phone || order.manualContact),
            order: order.orderNumber,
            payment_mode: isCOD ? 'COD' : 'Prepaid',
            cod_amount: isCOD ? String(payable) : '0',
            total_amount: String(payable),
            order_date: fmtDate(order.createdAt || order.date),
            products_desc: desc,
            hsn_code: company.hsnCode || '',
            quantity: String(qty),
            waybill: '',                 // blank ⇒ Delhivery auto-assigns
            shipment_width: String(dims.breadth),
            shipment_height: String(dims.height),
            shipment_length: String(dims.length),
            weight: String(grams),
            seller_name: company.legalName,
            seller_add: [company.address.line1, company.address.line2, company.address.city, company.address.state, company.address.pincode].filter(Boolean).join(', '),
            seller_gst_tin: company.gstin || '',
            return_name: company.legalName,
            return_add: [company.address.line1, company.address.line2].filter(Boolean).join(', '),
            return_pin: company.address.pincode,
            return_city: company.address.city,
            return_state: company.address.state,
            return_country: company.address.country || 'India',
            return_phone: phone10(company.care.phone),
        }

        const payload = { shipments: [shipment], pickup_location: { name: wh.pickupLocation } }
        const { ok, status, data } = await postForm('/api/cmu/create.json', { format: 'json', data: JSON.stringify(payload) })

        const pkg = data?.packages?.[0] || {}
        if (!ok || data?.success === false || !pkg.waybill || /fail/i.test(pkg.status || '')) {
            const why = (pkg.remarks && pkg.remarks.join('; ')) || data?.rmk || `HTTP ${status}`
            throw new Error(`Delhivery manifest failed for ${order.orderNumber}: ${why}`)
        }

        const waybill = pkg.waybill
        const labelUrl = await fetchLabelUrl(waybill)

        return {
            awb: waybill,
            courierName: 'Delhivery',
            courierCompanyId: 'delhivery',
            labelUrl,
            manifestUrl: null,
            providerShipmentId: waybill,
            providerOrderId: pkg.refnum || order.orderNumber,
            appliedWeight: weightKg,
            cod: isCOD,
            charges: null,
            trackingUrl: `https://www.delhivery.com/track/package/${waybill}`,
            expectedDelivery: null,
            raw: data,
        }
    },

    /** Pull real-time tracking for one waybill. */
    async getStatus(awb) {
        const data = await get(`/api/v1/packages/json/?waybill=${encodeURIComponent(awb)}&verbose=2`)
        const sh = data?.ShipmentData?.[0]?.Shipment
        if (!sh) return { status: null, currentLocation: null, events: [], raw: data }

        const scans = sh.Scans || []
        const events = scans.map((x) => {
            const d = x.ScanDetail || {}
            return {
                status: mapDelhiveryStatus(d.ScanType || d.Scan) || 'in_transit',
                description: d.Instructions || d.Scan || 'Update',
                location: d.ScannedLocation || '',
                timestamp: d.StatusDateTime || d.ScanDateTime ? new Date(d.StatusDateTime || d.ScanDateTime) : new Date(),
            }
        })
        const st = sh.Status || {}
        const status = mapDelhiveryStatus(st.Status) || events[events.length - 1]?.status || null
        return {
            status,
            currentLocation: st.StatusLocation || scans[scans.length - 1]?.ScanDetail?.ScannedLocation || null,
            deliveredDate: st.StatusType === 'DL' && st.StatusDateTime ? new Date(st.StatusDateTime) : null,
            trackUrl: `https://www.delhivery.com/track/package/${awb}`,
            courierCompanyId: 'delhivery',
            events,
            raw: data,
        }
    },

    /** Pull tracking for many waybills at once ⇒ { awb: statusResult }. */
    async getStatusBulk(awbs) {
        if (!awbs?.length) return {}
        const data = await get(`/api/v1/packages/json/?waybill=${awbs.map(encodeURIComponent).join(',')}&verbose=2`)
        const out = {}
        for (const entry of (data?.ShipmentData || [])) {
            const sh = entry?.Shipment
            if (!sh?.AWB) continue
            const scans = sh.Scans || []
            const st = sh.Status || {}
            const events = scans.map((x) => {
                const d = x.ScanDetail || {}
                return {
                    status: mapDelhiveryStatus(d.ScanType || d.Scan) || 'in_transit',
                    description: d.Instructions || d.Scan || 'Update',
                    location: d.ScannedLocation || '',
                    timestamp: d.StatusDateTime || d.ScanDateTime ? new Date(d.StatusDateTime || d.ScanDateTime) : new Date(),
                }
            })
            out[String(sh.AWB)] = {
                status: mapDelhiveryStatus(st.Status) || events[events.length - 1]?.status || null,
                currentLocation: st.StatusLocation || null,
                deliveredDate: st.StatusType === 'DL' && st.StatusDateTime ? new Date(st.StatusDateTime) : null,
                trackUrl: `https://www.delhivery.com/track/package/${sh.AWB}`,
                events,
            }
        }
        return out
    },

    /** Cancel a shipment by waybill (before pickup). */
    async cancel(awb) {
        const awbs = Array.isArray(awb) ? awb : [awb]
        for (const w of awbs) {
            await postJson('/api/p/edit', { waybill: w, cancellation: 'true' })
        }
        return true
    },

    /** Pincode serviceability for the destination. Delhivery is single-carrier. */
    async serviceability({ to, paymentMode = 'prepaid' }) {
        const data = await get(`/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(to)}`)
        const pc = data?.delivery_codes?.[0]?.postal_code
        const prepaidOk = pc?.pre_paid === 'Y'
        const codOk = pc?.cod === 'Y'
        const serviceable = !!pc && (String(paymentMode).toLowerCase() === 'cod' ? codOk : prepaidOk)
        return {
            serviceable,
            zone: pc?.sort_code || null,
            carriers: serviceable ? [{ carrier_id: 'delhivery', carrier_name: 'Delhivery' }] : [],
            raw: data,
        }
    },

    /** Register a pickup warehouse (its name becomes the pickup_location id). */
    async createWarehouse(details) {
        const body = {
            name: details.name,
            email: details.email,
            phone: phone10(details.phone),
            address: details.street,
            city: details.city,
            country: details.country || 'India',
            pin: String(details.zip || ''),
            return_address: details.street,
            return_pin: String(details.zip || ''),
            return_city: details.city,
            return_state: details.state,
            return_country: details.country || 'India',
        }
        const res = await fetch(`${BASE_URL}/api/backend/clientwarehouse/create/`, {
            method: 'POST',
            headers: { Authorization: authHeader(), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || data.success === false || data.error) {
            throw new Error(`Delhivery warehouse: ${data.message || data.error || (data.data && JSON.stringify(data.data)) || `HTTP ${res.status}`}`)
        }
        // Delhivery identifies the pickup location by its name.
        return { warehouseId: details.name, raw: data }
    },

    // No native push webhook configured; the background poller uses getStatus. A
    // generic parser is kept so a future Delhivery webhook can reuse the pipeline.
    parseWebhook(req) {
        const b = req.body || {}
        const awb = b.waybill || b.awb || b.AWB
        const raw = b.status || b.Status || b.ScanType || b.NSLCode
        if (!awb || !raw) return null
        const status = mapDelhiveryStatus(raw) || 'in_transit'
        return { awb: String(awb), status, currentLocation: b.location || b.StatusLocation, event: { status, description: b.instructions || raw, location: b.location || b.StatusLocation } }
    },
}

export default delhiveryAdapter
