const { GoogleSpreadsheet } = require("google-spreadsheet");
const { JWT } = require("google-auth-library");
require("dotenv").config();

async function getSheet() {
  try {
    const creds = JSON.parse(process.env.GOOGLE_CREDENTIALS);
    const auth = new JWT({
      email: creds.client_email,
      key: creds.private_key,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const doc = new GoogleSpreadsheet(process.env.SPREADSHEET_ID, auth);
    await doc.loadInfo();
    const sheet = doc.sheetsByIndex[0];
    
    // Load header row directly to avoid getter error
    try {
      await sheet.loadHeaderRow();
    } catch (e) {
      throw new Error(
        "❌ Sheet headers could not be loaded!\n" +
        "Make sure your Google Sheet has headers in the first row:\n" +
        "Name | Phone | Message type | Due Date | Status\n" +
        "Original error: " + e.message
      );
    }
    
    console.log("✅ Sheet headers loaded:", sheet.headerValues);
    return sheet;
  } catch (err) {
    console.error("❌ Google Sheet Error:", err.message);
    throw err;
  }
}

async function getPendingClients(msgType = null) {
  try {
    const sheet = await getSheet();
    const rows = await sheet.getRows();
    if (!rows || rows.length === 0) {
      console.log("ℹ️  No rows in sheet yet");
      return [];
    }
    return rows.filter((r) => {
      const statusMatch = r.get("Status")?.toLowerCase().trim() === "pending";
      const typeMatch = msgType
        ? r.get("Message type")?.toLowerCase().includes(msgType.toLowerCase())
        : true;
      return statusMatch && typeMatch;
    });
  } catch (err) {
    console.error("❌ Error getting pending clients:", err.message);
    return [];
  }
}

async function getAllClients() {
  try {
    const sheet = await getSheet();
    return await sheet.getRows();
  } catch (err) {
    console.error("❌ Error getting all clients:", err.message);
    return [];
  }
}

async function updateStatus(phone, newStatus) {
  try {
    const sheet = await getSheet();
    const rows = await sheet.getRows();
    for (const row of rows) {
      if (String(row.get("Phone")).trim() === String(phone).trim()) {
        row.set("Status", newStatus);
        await row.save();
        break;
      }
    }
  } catch (err) {
    console.error("❌ Error updating status:", err.message);
  }
}

async function addClient(name, phone, msgType, dueDate) {
  try {
    const sheet = await getSheet();
    await sheet.addRow({
      Name: name,
      Phone: String(phone),
      "Message type": msgType,
      "Due Date": dueDate,
      Status: "Pending",
    });
  } catch (err) {
    console.error("❌ Error adding client:", err.message);
    throw err;
  }
}

async function getMonthlyCount() {
  try {
    const sheet = await getSheet();
    const rows = await sheet.getRows();
    return rows.filter((r) => r.get("Status")?.toLowerCase() === "sent").length;
  } catch (err) {
    console.error("❌ Error getting monthly count:", err.message);
    return 0;
  }
}

module.exports = {
  getPendingClients,
  getAllClients,
  updateStatus,
  addClient,
  getMonthlyCount,
};