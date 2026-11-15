import mongoose from "mongoose";

// One pending login OTP per phone. The code is stored hashed, never in plain text,
// and Mongo's TTL index deletes the document once it expires.
const otpSchema = new mongoose.Schema({
    phone: { type: String, required: true, unique: true }, // E.164, e.g. +919876543210
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },                 // wrong guesses against this code
    sendCount: { type: Number, default: 1 },                // sends inside the current window
    windowStart: { type: Date, default: Date.now },         // start of the send-rate window
    lastSentAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
}, { timestamps: true });

otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 }); // keep 1h past expiry for rate limiting

const otpModel = mongoose.models.otp || mongoose.model("otp", otpSchema);

export default otpModel;
