import mongoose from 'mongoose';

// Customer-facing FAQs managed from the admin panel (M-05).
const faqSchema = new mongoose.Schema({
    question: { type: String, required: true },
    answer: { type: String, required: true },
    category: { type: String, default: 'General' },   // grouping tab on the FAQ page
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
}, { timestamps: true });

const faqModel = mongoose.models.faq || mongoose.model('faq', faqSchema);

export default faqModel;
