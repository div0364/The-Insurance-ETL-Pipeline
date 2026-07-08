require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');

const Agent = require('./models/Agent');
const User = require('./models/User');
const UserAccount = require('./models/UserAccount');
const LOB = require('./models/LOB');
const Carrier = require('./models/Carrier');
const Policy = require('./models/Policy');

const app = express();
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/insuremind';

app.use(cors());
app.use(express.json());

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir);
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  }
});
const upload = multer({ storage });


mongoose.connect(MONGO_URI)
  .then(() => console.log('Successfully connected to MongoDB.'))
  .catch(err => console.error('MongoDB connection error:', err));


app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please upload a file' });
  }

  const filePath = req.file.path;
  const fileType = req.file.originalname.endsWith('.csv') ? 'csv' : 'xlsx';

  console.log(`Spawning worker thread for file: ${filePath}`);


  const worker = new Worker(path.join(__dirname, 'workers', 'upload-worker.js'), {
    workerData: { filePath, fileType, mongoUri: MONGO_URI }
  });

  worker.on('message', (message) => {
    if (message.type === 'progress') {
      console.log(`Import Progress: ${message.percent}% - ${message.status}`);
    } else if (message.type === 'complete') {
      console.log(`Worker completed processing. Total records: ${message.count}`);
      
      fs.unlink(filePath, (err) => {
        if (err) console.error('Error deleting temp file:', err);
      });
      return res.json({ success: true, count: message.count, message: 'Data imported successfully' });
    } else if (message.type === 'error') {
      console.error('Worker thread error:', message.error);
      fs.unlink(filePath, (err) => {
        if (err) console.error('Error deleting temp file:', err);
      });
      return res.status(500).json({ error: message.error });
    }
  });

  worker.on('error', (err) => {
    console.error('Worker thread crashed:', err);
    fs.unlink(filePath, (err) => {
      if (err) console.error('Error deleting temp file:', err);
    });
    return res.status(500).json({ error: err.message });
  });

  worker.on('exit', (code) => {
    if (code !== 0) {
      console.log(`Worker thread stopped with exit code ${code}`);
    }
  });
});


app.get('/api/policies/search', async (req, res) => {
  try {
    const { username } = req.query;
    if (!username) {
      return res.status(400).json({ error: 'Username query parameter is required' });
    }

   
    const matchingUsers = await User.find({
      firstname: { $regex: new RegExp(username, 'i') }
    });

    if (matchingUsers.length === 0) {
      return res.json([]);
    }

    const userIds = matchingUsers.map(u => u._id);

    
    const policies = await Policy.find({ user: { $in: userIds } })
      .populate('user')
      .populate('policyCategory')
      .populate('company');

    return res.json(policies);
  } catch (error) {
    console.error('Error searching policy info:', error);
    return res.status(500).json({ error: error.message });
  }
});


app.get('/api/policies/aggregated', async (req, res) => {
  try {
    const aggregationResult = await User.aggregate([
      {
        $lookup: {
          from: 'policies',
          localField: '_id',
          foreignField: 'user',
          as: 'policies'
        }
      },
      {
        $lookup: {
          from: 'useraccounts',
          localField: '_id',
          foreignField: 'userId',
          as: 'accounts'
        }
      },
      {
        $project: {
          firstname: 1,
          email: 1,
          phone: 1,
          dob: 1,
          state: 1,
          userType: 1,
          accountName: { $arrayElemAt: ['$accounts.accountName', 0] },
          policyCount: { $size: '$policies' },
          policies: {
            $map: {
              input: '$policies',
              as: 'p',
              in: {
                policyNumber: '$$p.policyNumber',
                policyStartDate: '$$p.policyStartDate',
                policyEndDate: '$$p.policyEndDate'
              }
            }
          }
        }
      },
      {
        $sort: { policyCount: -1 }
      }
    ]);

    return res.json(aggregationResult);
  } catch (error) {
    console.error('Error fetching aggregated data:', error);
    return res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
