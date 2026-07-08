const { parentPort, workerData } = require('worker_threads');
const mongoose = require('mongoose');
const fs = require('fs');
const csv = require('csv-parser');
const xlsx = require('xlsx');

const Agent = require('../models/Agent');
const User = require('../models/User');
const UserAccount = require('../models/UserAccount');
const LOB = require('../models/LOB');
const Carrier = require('../models/Carrier');
const Policy = require('../models/Policy');

function parseDate(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}

async function processFile() {
  const { filePath, fileType } = workerData;
  const rows = [];

  parentPort.postMessage({ type: 'progress', percent: 10, status: 'Reading file...' });

  if (fileType === 'csv' || filePath.endsWith('.csv')) {
    await new Promise((resolve, reject) => {
      fs.createReadStream(filePath)
        .pipe(csv())
        .on('data', (data) => rows.push(data))
        .on('end', resolve)
        .on('error', reject);
    });
  } else {
    const workbook = xlsx.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const sheetRows = xlsx.utils.sheet_to_json(worksheet);
    rows.push(...sheetRows);
  }

  const totalRows = rows.length;
  parentPort.postMessage({ type: 'progress', percent: 30, status: `Parsed ${totalRows} rows. Upserting Agents, LOBs, and Carriers...` });

  const agentNames = [...new Set(rows.map(r => r.agent).filter(Boolean))];
  const agentOps = agentNames.map(name => ({
    updateOne: {
      filter: { name },
      update: { $setOnInsert: { name } },
      upsert: true
    }
  }));
  if (agentOps.length) await Agent.bulkWrite(agentOps);
  const agents = await Agent.find({});
  const agentMap = new Map(agents.map(a => [a.name, a._id]));


  const lobNames = [...new Set(rows.map(r => r.category_name).filter(Boolean))];
  const lobOps = lobNames.map(categoryName => ({
    updateOne: {
      filter: { categoryName },
      update: { $setOnInsert: { categoryName } },
      upsert: true
    }
  }));
  if (lobOps.length) await LOB.bulkWrite(lobOps);
  const lobs = await LOB.find({});
  const lobMap = new Map(lobs.map(l => [l.categoryName, l._id]));

  
  const carrierNames = [...new Set(rows.map(r => r.company_name).filter(Boolean))];
  const carrierOps = carrierNames.map(companyName => ({
    updateOne: {
      filter: { companyName },
      update: { $setOnInsert: { companyName } },
      upsert: true
    }
  }));
  if (carrierOps.length) await Carrier.bulkWrite(carrierOps);
  const carriers = await Carrier.find({});
  const carrierMap = new Map(carriers.map(c => [c.companyName, c._id]));

  parentPort.postMessage({ type: 'progress', percent: 60, status: `Upserting Users...` });

  // 4. Bulk Upsert Users
  const userMapByEmail = new Map();
  rows.forEach(r => {
    if (!r.email) return;
    const email = r.email.toLowerCase().trim();
    if (!userMapByEmail.has(email)) {
      userMapByEmail.set(email, {
        firstname: r.firstname || '',
        dob: parseDate(r.dob) || new Date('1970-01-01'),
        address: r.address || '',
        phone: r.phone || '',
        state: r.state || '',
        zip: r.zip || '',
        email: email,
        gender: r.gender || '',
        userType: r.userType || ''
      });
    }
  });

  const userOps = Array.from(userMapByEmail.values()).map(userDoc => ({
    updateOne: {
      filter: { email: userDoc.email },
      update: { $set: userDoc },
      upsert: true
    }
  }));
  if (userOps.length) await User.bulkWrite(userOps);
  const users = await User.find({});
  const userMap = new Map(users.map(u => [u.email, u._id]));

  // 5. Bulk Upsert User Accounts
  const accountOps = [];
  const processedAccounts = new Set();
  rows.forEach(r => {
    if (!r.email || !r.account_name) return;
    const email = r.email.toLowerCase().trim();
    const userId = userMap.get(email);
    if (!userId) return;
    const key = `${email}:${r.account_name}`;
    if (!processedAccounts.has(key)) {
      processedAccounts.add(key);
      accountOps.push({
        updateOne: {
          filter: { accountName: r.account_name, userId },
          update: { $setOnInsert: { accountName: r.account_name, userId } },
          upsert: true
        }
      });
    }
  });
  if (accountOps.length) await UserAccount.bulkWrite(accountOps);

  parentPort.postMessage({ type: 'progress', percent: 80, status: `Upserting Policies...` });

  // 6. Bulk Upsert Policies
  const policyOps = [];
  rows.forEach(r => {
    if (!r.policy_number) return;
    const email = r.email ? r.email.toLowerCase().trim() : null;
    const userId = email ? userMap.get(email) : null;
    const lobId = r.category_name ? lobMap.get(r.category_name) : null;
    const carrierId = r.company_name ? carrierMap.get(r.company_name) : null;

    if (!userId || !lobId || !carrierId) return;

    policyOps.push({
      updateOne: {
        filter: { policyNumber: r.policy_number },
        update: {
          $set: {
            policyNumber: r.policy_number,
            policyStartDate: parseDate(r.policy_start_date) || new Date(),
            policyEndDate: parseDate(r.policy_end_date) || new Date(),
            policyCategory: lobId,
            company: carrierId,
            user: userId
          }
        },
        upsert: true
      }
    });
  });
  if (policyOps.length) await Policy.bulkWrite(policyOps);

  parentPort.postMessage({ type: 'complete', count: totalRows });
}

mongoose.connect(workerData.mongoUri)
  .then(() => processFile())
  .catch(err => {
    parentPort.postMessage({ type: 'error', error: err.message });
  });
