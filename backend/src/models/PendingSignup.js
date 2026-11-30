import mongoose from 'mongoose';

// Persist phone verification across app reinstalls without creating an active user.
const pendingSignupSchema = new mongoose.Schema({
    phoneNumber: { type: String, required: true, unique: true },
    lastVerifiedAt: { type: Date, required: true },
}, { timestamps: true });

export default mongoose.model('PendingSignup', pendingSignupSchema);
