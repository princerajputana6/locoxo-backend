// WhatsApp OTP via MSG91.
// We generate the code, send it with an approved WhatsApp authentication template
// through MSG91's outbound-message API, and verify it ourselves (hashed, expiring,
// attempt-limited). Same interface the old Twilio service exposed.
import crypto from "crypto";
import otpModel from "../models/otpModel.js";

const MSG91_URL = "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";

const OTP_TTL_MS = 5 * 60 * 1000;       // code valid for 5 minutes
const RESEND_COOLDOWN_MS = 30 * 1000;   // min gap between sends to one number
const MAX_SENDS_PER_WINDOW = 5;         // max sends per number...
const SEND_WINDOW_MS = 60 * 60 * 1000;  // ...per hour
const MAX_ATTEMPTS = 5;                 // wrong guesses before the code is burned

const isConfigured = () =>
    !!(process.env.MSG91_AUTH_KEY &&
       process.env.MSG91_WA_INTEGRATED_NUMBER &&
       process.env.MSG91_WA_TEMPLATE_NAME);

// Dev fallback (fixed code 123456) only outside production, so a missing key can
// never let someone log in as any number on the live site.
const devMode = () => !isConfigured() && process.env.NODE_ENV !== "production";

// Normalise an Indian number to E.164 (+91...) if no country code present.
const normalisePhone = (phone) => {
    let p = String(phone || "").trim().replace(/[\s\-()]/g, "");
    if (!p) return "";
    if (p.startsWith("+")) return p;
    if (p.length === 10) return "+91" + p; // default to India
    return "+" + p;
};

const isValidE164 = (p) => /^\+[1-9]\d{9,14}$/.test(p);

const hashCode = (phone, code) =>
    crypto.createHmac("sha256", process.env.JWT_SECRET || "locoxo-otp")
        .update(`${phone}:${code}`).digest("hex");

const sendWhatsAppTemplate = async (to, code) => {
    const components = { body_1: { type: "text", value: code } };
    // Authentication templates carry a copy-code / URL button that also needs the code.
    if (process.env.MSG91_WA_OTP_BUTTON !== "false") {
        components.button_1 = { subtype: "url", type: "text", value: code };
    }
    const template = {
        name: process.env.MSG91_WA_TEMPLATE_NAME,
        language: { code: process.env.MSG91_WA_TEMPLATE_LANG || "en", policy: "deterministic" },
        to_and_components: [{ to: [to.replace("+", "")], components }],
    };
    if (process.env.MSG91_WA_TEMPLATE_NAMESPACE) template.namespace = process.env.MSG91_WA_TEMPLATE_NAMESPACE;

    const res = await fetch(MSG91_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", accept: "application/json", authkey: process.env.MSG91_AUTH_KEY },
        body: JSON.stringify({
            integrated_number: process.env.MSG91_WA_INTEGRATED_NUMBER.replace(/\D/g, ""),
            content_type: "template",
            payload: { messaging_product: "whatsapp", type: "template", template },
        }),
    });
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = { raw: text }; }
    if (!res.ok || body.hasError || body.status === "fail" || body.type === "error") {
        console.error("[msg91] WhatsApp OTP send failed:", res.status, text.slice(0, 500));
        throw new Error("Could not send OTP on WhatsApp. Please try again.");
    }
    return body;
};

// Send an OTP to the given phone number on WhatsApp.
const sendOtp = async (phone) => {
    const to = normalisePhone(phone);
    if (!isValidE164(to)) throw new Error("Invalid phone number");

    if (!isConfigured() && !devMode()) {
        console.error("[msg91] MSG91 WhatsApp OTP is not configured (MSG91_AUTH_KEY / MSG91_WA_INTEGRATED_NUMBER / MSG91_WA_TEMPLATE_NAME)");
        throw new Error("OTP login is temporarily unavailable. Please use another sign-in method.");
    }

    const now = Date.now();
    const existing = await otpModel.findOne({ phone: to });
    let sendCount = 1, windowStart = new Date(now);
    if (existing) {
        if (now - existing.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
            const wait = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.lastSentAt.getTime())) / 1000);
            throw new Error(`Please wait ${wait}s before requesting another OTP`);
        }
        if (now - existing.windowStart.getTime() < SEND_WINDOW_MS) {
            if (existing.sendCount >= MAX_SENDS_PER_WINDOW) throw new Error("Too many OTP requests. Please try again later.");
            sendCount = existing.sendCount + 1;
            windowStart = existing.windowStart;
        }
    }

    const code = devMode() ? "123456" : String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    if (devMode()) console.warn("[msg91] MSG91 not configured — DEV OTP 123456");
    else await sendWhatsAppTemplate(to, code);

    await otpModel.findOneAndUpdate(
        { phone: to },
        { codeHash: hashCode(to, code), attempts: 0, sendCount, windowStart, lastSentAt: new Date(now), expiresAt: new Date(now + OTP_TTL_MS) },
        { upsert: true }
    );
    return { to, dev: devMode() };
};

// Verify a submitted OTP code. Each code works once.
const checkOtp = async (phone, code) => {
    const to = normalisePhone(phone);
    if (!isValidE164(to)) throw new Error("Invalid phone number");
    const submitted = String(code || "").trim();

    const doc = await otpModel.findOne({ phone: to });
    if (!doc || doc.expiresAt.getTime() < Date.now() || doc.codeHash === "used") return { to, approved: false };
    if (doc.attempts >= MAX_ATTEMPTS) return { to, approved: false, locked: true };

    const ok = /^\d{6}$/.test(submitted) &&
        crypto.timingSafeEqual(Buffer.from(hashCode(to, submitted)), Buffer.from(doc.codeHash));
    if (!ok) {
        await otpModel.updateOne({ _id: doc._id }, { $inc: { attempts: 1 } });
        return { to, approved: false };
    }
    // Burn the code but keep the doc so resend/rate limits still apply.
    await otpModel.updateOne({ _id: doc._id }, { codeHash: "used", expiresAt: new Date() });
    return { to, approved: true, dev: devMode() };
};

export { sendOtp, checkOtp, normalisePhone, isConfigured };
