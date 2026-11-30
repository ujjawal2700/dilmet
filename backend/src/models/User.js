/**
 * User Model - Base User Schema
 * @owner: Sujal (Shared - Both review required for changes)
 * @purpose: User authentication, profile, and role management
 * 
 * NOTE: Chat-related fields (socketId, isOnline, lastSeen) are managed by Harsh
 * NOTE: Wallet fields (coinBalance, memberTier) are managed by Sujal
 */

import mongoose from 'mongoose';

const legalConsentSchema = new mongoose.Schema({
  termsAccepted: { type: Boolean, required: true },
  privacyAccepted: { type: Boolean, required: true },
  termsVersion: { type: String, required: true },
  privacyVersion: { type: String, required: true },
  acceptedAt: { type: Date, required: true },
  method: { type: String, enum: ['signup_checkbox'], required: true },
  ipAddress: { type: String, default: '' },
  userAgent: { type: String, maxlength: 500, default: '' },
}, { _id: false });

const userSchema = new mongoose.Schema(
  {
    // Authentication Fields (Sujal)
    phoneNumber: {
      type: String,
      required: [true, 'Phone number is required'],
      unique: true,
      trim: true,
      match: [/^\d{12}$/, 'Please provide a valid 12-digit phone number with 91 prefix'],
      index: true,
    },
    // Server-verified evidence of the policy versions accepted at signup.
    // Hidden from normal API responses; it remains available for compliance audits.
    legalConsent: {
      type: legalConsentSchema,
      select: false,
    },
    role: {
      type: String,
      enum: ['male', 'female', 'admin'],
      required: [true, 'Role is required'],
      index: true,
    },
    approvalStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'resubmit_requested'],
      default: 'pending',
      index: true,
    },
    signupCompletedAt: Date,
    genderPreference: {
      type: String,
      enum: ['male', 'female', 'both'],
    },

    isVerified: {
      type: Boolean,
      default: false,
    },
    // AI companion accounts (bot profiles shown with a visible AI badge).
    // Persona details live in the AiPersona model.
    isAiCompanion: {
      type: Boolean,
      default: false,
      index: true,
    },
    // Availability of a labelled AI companion, independent of human sockets.
    aiPresenceActiveUntil: Date,
    aiPresenceNextAt: Date,
    aiPresenceWakeAt: Date,
    aiLastUserMessageAt: Date,
    // Male preference: whether AI companions appear in discovery and send openers
    showAiCompanions: {
      type: Boolean,
      default: true,
    },
    isBlocked: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },

    // Firebase Cloud Messaging tokens for push notifications
    // Single token per platform (replaced on each login from that platform)
    fcmTokensWeb: {
      type: String,
      default: null,
    },
    fcmTokensApp: {
      type: String,
      default: null,
    },

    // Blocking Relationships & Admin Block Tracking
    // Users that this user has blocked (cannot communicate with them)
    blockedUsers: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    }],
    // Users who have blocked this user (this user cannot communicate with them)
    blockedBy: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    }],
    // Admin-initiated block information
    blockReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Block reason cannot exceed 500 characters'],
    },
    blockedAt: {
      type: Date,
    },
    blockedByAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User', // Admin who blocked this user
    },

    // Chat-Related Fields (Harsh - Chat Domain)
    socketId: {
      type: String,
      default: null,
      index: true,
    },
    isOnline: {
      type: Boolean,
      default: false,
      index: true,
    },
    lastSeen: {
      type: Date,
      default: Date.now,
    },
    // Video Call Fields (for paid video calling feature)
    isOnCall: {
      type: Boolean,
      default: false,
      index: true,
    },
    lockedCoins: {
      type: Number,
      default: 0,
      min: [0, 'Locked coins cannot be negative'],
    },

    // Wallet Fields (Sujal - Wallet Domain)
    coinBalance: {
      type: Number,
      default: 0,
      min: [0, 'Coin balance cannot be negative'],
    },
    totalCoinsSpent: {
      type: Number,
      default: 0,
      min: [0, 'Total coins spent cannot be negative'],
      index: true,
    },
    memberTier: {
      type: String,
      enum: ['basic', 'silver', 'gold', 'platinum'],
      default: 'basic',
    },
    memberTierUpdatedAt: {
      type: Date,
      default: null,
    },
    // Daily Reward Tracking (for daily login bonus)
    lastDailyRewardDate: {
      type: Date,
      default: null,
    },
    // Badges earned through various activities
    badges: [{
      id: {
        type: String,
        required: true,
      },
      name: {
        type: String,
        required: true,
      },
      icon: {
        type: String,
        default: 'workspace_premium',
      },
      category: {
        type: String,
        enum: ['membership', 'achievement', 'special', 'limited', 'vip'],
        default: 'achievement',
      },
      isUnlocked: {
        type: Boolean,
        default: false,
      },
      unlockedAt: {
        type: Date,
        default: Date.now,
      },
    }],

    // Profile Fields (Sujal - Profile Domain)
    profile: {
      name: {
        type: String,
        trim: true,
      },
      // Multilingual name fields for translation caching
      name_en: {
        type: String,
        trim: true,
      },
      name_hi: {
        type: String,
        trim: true,
      },
      dateOfBirth: Date,
      age: {
        type: Number,
        min: [18, 'Age must be at least 18'],
        max: [100, 'Age must be less than 100'],
      },
      bio: {
        type: String,
        maxlength: [500, 'Bio cannot exceed 500 characters'],
      },
      // Multilingual bio fields for translation caching
      bio_en: {
        type: String,
        maxlength: [500, 'Bio cannot exceed 500 characters'],
      },
      bio_hi: {
        type: String,
        maxlength: [500, 'Bio cannot exceed 500 characters'],
      },
      photos: [
        {
          url: String,
          isPrimary: {
            type: Boolean,
            default: false,
          },
          uploadedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      // Consolidated location structure (GeoJSON for MongoDB geospatial queries)
      location: {
        fullAddress: String, // Complete formatted address from Google Maps (e.g., "123 Main St, Andheri West, Mumbai, Maharashtra 400053, India")
        city: String,
        state: String,
        country: String,
        // GeoJSON Point for geospatial queries
        coordinates: {
          type: {
            type: String,
            enum: ['Point'],
            default: 'Point',
          },
          coordinates: {
            type: [Number], // [longitude, latitude]
            default: [0, 0],
          },
        },
      },
      occupation: String,
      interests: [String],
      preferences: {
        ageRange: {
          min: Number,
          max: Number,
        },
        maxDistance: Number,
      },
    },

    // Female-Specific Fields (Sujal)
    // approvalStatus index moved to top level for clarity
    approvalReviewedAt: Date,
    approvalReviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    rejectionReason: String,
    // Verification Documents (Aadhaar Card)
    verificationDocuments: {
      aadhaarCard: {
        url: String,
        publicId: String, // Cloudinary public ID
        uploadedAt: Date,
        verified: {
          type: Boolean,
          default: false,
        },
      },
    },

    // Timestamps
    lastLoginAt: Date,

    // Referral Fields
    referralId: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      index: true,
    },
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    referralCount: {
      type: Number,
      default: 0,
    },
    // Set the first time this user completes a coin recharge (used to gate
    // one-time referral rewards to the referrer)
    firstRechargeAt: {
      type: Date,
      default: null,
    },
    // Internal migration flag
    blockedBySyncFlag: {
      type: Boolean,
      default: false,
      select: false, // Hide from API responses
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Indexes for performance
userSchema.index({ blockedUsers: 1 });
userSchema.index({ 'profile.location.coordinates': '2dsphere' });
userSchema.index({ role: 1, approvalStatus: 1, isActive: 1, isDeleted: 1 });
userSchema.index({ isOnline: 1, lastSeen: -1 });
userSchema.index({ isAiCompanion: 1, aiPresenceNextAt: 1 });
userSchema.index({ coinBalance: -1 });
// Comprehensive indexes for discovery performance (Role -> Status -> Flags -> Sort)
userSchema.index({ role: 1, approvalStatus: 1, isActive: 1, isDeleted: 1, isBlocked: 1, isOnline: -1, lastSeen: -1 }); // 'All' and 'Online'
userSchema.index({ role: 1, approvalStatus: 1, isActive: 1, isDeleted: 1, isBlocked: 1, createdAt: -1 }); // 'New'
userSchema.index({ role: 1, approvalStatus: 1, isActive: 1, isDeleted: 1, isBlocked: 1, isOnline: -1, coinBalance: -1, lastSeen: -1 }); // 'Popular'

// Virtual: Full name
userSchema.virtual('fullName').get(function () {
  return this.profile?.name || `User ${this.phoneNumber}`;
});

// Virtual: Primary photo
userSchema.virtual('primaryPhoto').get(function () {
  const primary = this.profile?.photos?.find((p) => p.isPrimary);
  return primary?.url || this.profile?.photos?.[0]?.url || null;
});

// Before save: Validate coin balance is not negative
userSchema.pre('save', async function (next) {
  if (this.isModified('coinBalance') && this.coinBalance < 0) {
    return next(new Error('Coin balance cannot be negative'));
  }
  next();
});

// After save: If balance changed, verify consistency (lazy import to avoid circular dependency)
userSchema.post('save', async function (doc) {
  if (this.isModified('coinBalance')) {
    // Lazy import to avoid circular dependency
    import('../core/consistency/dataConsistency.js').then(({ default: dataConsistency }) => {
      import('../utils/logger.js').then(({ default: logger }) => {
        dataConsistency.verifyUserBalance(doc._id)
          .then(result => {
            if (!result.valid) {
              logger.warn(`⚠️ Balance inconsistency detected for user ${doc._id}`);
            }
          })
          .catch(err => {
            logger.error(`Error verifying balance: ${err.message}`);
          });
      });
    });
  }
});

// Before remove: Handle cascade deletes
userSchema.pre('remove', async function (next) {
  const session = this.$session();

  if (session) {
    // Lazy import to avoid circular dependency
    const { default: relationshipManager } = await import('../core/relationships/relationshipManager.js');
    await relationshipManager.handleCascadeDelete(
      this._id,
      'user',
      session
    );
  }

  next();
});

// Instance method: Check if password changed after token issued
userSchema.methods.changedPasswordAfter = function (JWTTimestamp) {
  if (this.passwordChangedAt) {
    const changedTimestamp = parseInt(this.passwordChangedAt.getTime() / 1000, 10);
    return JWTTimestamp < changedTimestamp;
  }
  // False means not changed
  return false;
};

const User = mongoose.model('User', userSchema);

export default User;
