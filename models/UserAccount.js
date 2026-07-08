const mongoose = require('mongoose');

const UserAccountSchema = new mongoose.Schema({
  accountName: {
    type: String,
    required: true,
    index: true,
    trim: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  }
}, { timestamps: true });

module.exports = mongoose.model('UserAccount', UserAccountSchema);
