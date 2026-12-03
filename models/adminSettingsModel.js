import mongoose from 'mongoose';

const MODULES = ['Dashboard', 'Orders', 'Products', 'Customers', 'Marketing', 'Reports', 'Settings'];
const defaultPerms = () => MODULES.map((m) => ({
    module: m,
    view: ['Dashboard', 'Orders', 'Products', 'Customers', 'Marketing', 'Reports'].includes(m),
    add: ['Orders', 'Products', 'Marketing'].includes(m),
    edit: ['Orders', 'Products', 'Customers', 'Marketing'].includes(m),
    delete: ['Products', 'Marketing'].includes(m),
}));

// Singleton for Admin Management: staff permission matrix + security settings.
const adminSettingsSchema = new mongoose.Schema({
    key: { type: String, default: 'global', unique: true },
    staffPermissions: {
        type: [{ module: String, view: Boolean, add: Boolean, edit: Boolean, delete: Boolean }],
        default: defaultPerms,
    },
    otpRequired: { type: Boolean, default: true },
    twoFactor: { type: Boolean, default: false },
    adminMobile: { type: String, default: '+91 98765 43210' },
    mobileVerified: { type: Boolean, default: true },

    // Delivery-partner pickup warehouse, registered at runtime (Delhivery: the
    // warehouse name IS the pickup_location id used on every manifest).
    shipping: {
        provider: { type: String },          // e.g. 'delhivery'
        warehouseId: { type: String },       // carrier warehouse id / pickup name
        pickupLocation: { type: String },    // pickup location name sent on shipments
        warehouseName: { type: String },
        createdAt: { type: Date },
    },
}, { timestamps: true });

const adminSettingsModel = mongoose.models.adminSettings || mongoose.model('adminSettings', adminSettingsSchema);

export const getAdminSettings = async () => {
    let doc = await adminSettingsModel.findOne({ key: 'global' });
    if (!doc) doc = await adminSettingsModel.create({ key: 'global' });
    return doc;
};

export default adminSettingsModel;
