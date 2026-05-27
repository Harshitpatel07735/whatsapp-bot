const cron = require("node-cron");
const { getPendingClients, updateStatus, getMonthlyCount } = require("./sheets");

let _sendWA = null;   // WhatsApp send function
let _sendTG = null;   // Telegram alert function

function init(sendWhatsApp, sendTelegram) {
  _sendWA = sendWhatsApp;
  _sendTG = sendTelegram;
}

function buildMessage(client) {
  const name    = client.get("Name");
  const type    = client.get("Message Type")?.toLowerCase();
  const dueDate = client.get("Due Date") || "soon";

  if (type?.includes("payment")) {
    return `Hi ${name}, your payment is due on ${dueDate}. Kindly clear it at the earliest. Thank you!`;
  } else if (type?.includes("follow")) {
    return `Hi ${name}, just following up with you. Please let us know if you need any assistance. Thank you!`;
  } else {
    return `Hi ${name}, this is a reminder from us. Please get in touch if you need anything. Thank you!`;
  }
}

// Runs every day at 10:00 AM
function startScheduler() {
  cron.schedule("0 10 * * *", async () => {
    console.log("⏰ Auto scheduler running...");
    const clients = await getPendingClients();
    if (!clients.length) {
      await _sendTG("📭 No pending messages today.");
      return;
    }

    let sent = 0, failed = 0;
    for (const c of clients) {
      const phone = c.get("Phone");
      const msg   = buildMessage(c);
      const ok    = await _sendWA(phone, msg);
      if (ok) { await updateStatus(phone, "Sent"); sent++; }
      else    { failed++; }
      await delay(2000); // 2s gap between messages to avoid ban
    }

    const monthly = await getMonthlyCount();
    let report = `✅ Auto-Send Complete!\n📤 Sent: ${sent}\n❌ Failed: ${failed}\n📊 Total Sent This Month: ${monthly}`;
    await _sendTG(report);
  });

  console.log("✅ Scheduler started — auto-sends daily at 10:00 AM");
}

function delay(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

module.exports = { init, startScheduler, buildMessage, delay };
