import faqModel from '../models/faqModel.js';

// GET /api/faq/list  — public; ?all=true (admin view) returns inactive too.
const listFaqs = async (req, res) => {
    try {
        const filter = {};
        if (req.query.all !== 'true') filter.isActive = true;
        if (req.query.category && req.query.category !== 'All') filter.category = req.query.category;
        const faqs = await faqModel.find(filter).sort({ displayOrder: 1, createdAt: 1 });
        res.json({ success: true, faqs });
    } catch (error) {
        console.log(error);
        res.json({ success: false, message: error.message });
    }
};

// POST /api/faq/add  (adminAuth)
const addFaq = async (req, res) => {
    try {
        const { question, answer, category, displayOrder, isActive } = req.body;
        if (!question || !answer) return res.json({ success: false, message: 'Question and answer are required' });
        const faq = await faqModel.create({
            question, answer,
            category: category || 'General',
            displayOrder: Number(displayOrder) || 0,
            isActive: isActive === undefined ? true : (isActive === 'true' || isActive === true),
        });
        res.json({ success: true, message: 'FAQ created', faq });
    } catch (error) {
        console.log(error);
        res.json({ success: false, message: error.message });
    }
};

// PUT /api/faq/update/:id  (adminAuth)
const updateFaq = async (req, res) => {
    try {
        const b = req.body;
        const update = {};
        if (b.question !== undefined) update.question = b.question;
        if (b.answer !== undefined) update.answer = b.answer;
        if (b.category !== undefined) update.category = b.category;
        if (b.displayOrder !== undefined) update.displayOrder = Number(b.displayOrder) || 0;
        if (b.isActive !== undefined) update.isActive = b.isActive === 'true' || b.isActive === true;
        const faq = await faqModel.findByIdAndUpdate(req.params.id, update, { new: true });
        if (!faq) return res.json({ success: false, message: 'FAQ not found' });
        res.json({ success: true, message: 'FAQ updated', faq });
    } catch (error) {
        console.log(error);
        res.json({ success: false, message: error.message });
    }
};

// DELETE /api/faq/remove/:id  (adminAuth)
const deleteFaq = async (req, res) => {
    try {
        const faq = await faqModel.findByIdAndDelete(req.params.id);
        if (!faq) return res.json({ success: false, message: 'FAQ not found' });
        res.json({ success: true, message: 'FAQ deleted' });
    } catch (error) {
        console.log(error);
        res.json({ success: false, message: error.message });
    }
};

export { listFaqs, addFaq, updateFaq, deleteFaq };
