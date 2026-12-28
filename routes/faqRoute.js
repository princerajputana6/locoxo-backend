import express from 'express';
import { listFaqs, addFaq, updateFaq, deleteFaq } from '../controllers/faqController.js';
import adminAuth from '../middleware/adminAuth.js';

const faqRouter = express.Router();

faqRouter.get('/list', listFaqs);
faqRouter.post('/add', adminAuth, addFaq);
faqRouter.put('/update/:id', adminAuth, updateFaq);
faqRouter.delete('/remove/:id', adminAuth, deleteFaq);

export default faqRouter;
