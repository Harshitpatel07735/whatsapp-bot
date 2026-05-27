require("dotenv").config();
const { Client, LocalAuth }  = require("whatsapp-web.js");
const qrcode                 = require("qrcode-terminal");
const { Bot }                = require("grammy");
const {
  getPendingClients, getAllClients,
  updateStatus, addClient, getMonthlyCount,
} = require("./sheets");
const { init, startScheduler, buildMessage, delay } = require("./scheduler");

// ── Telegram Bot ─────────────────────────────────────────────
const tgBot = new Bot(process.env.TELEGRAM_BOT_TOKEN);
let alertChatId = null; // stores client's Telegram chat ID

// Error handler for Telegram
tgBot.catch((err) => {
  console.error("❌ Telegram bot error:", err.message);
});

function sendTelegram(msg) {
  if (alertChatId) return tgBot.api.sendMessage(alertChatId, msg, { parse_mode: "Markdown" });
}

// ── WhatsApp Client ──────────────────────────────────────────
const waClient = new Client({
  authStrategy: new LocalAuth(), // saves session so no QR every time
  puppeteer: {
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
    headless: true,
  },
});

let waReady = false;

waClient.on("qr", (qr) => {
  // Print QR in terminal
  console.log("\n📱 SCAN THIS QR CODE WITH YOUR WHATSAPP\n");
  qrcode.generate(qr, { small: true });
  console.log("\n");
  if (alertChatId) {
    sendTelegram(
      "📱 *WhatsApp QR Code Ready!*\n\n" +
      "Check the server terminal/logs and scan the QR code with WhatsApp.\n\n" +
      "Steps:\n" +
      "1. Open WhatsApp on phone\n" +
      "2. Tap Menu (3 dots) → Linked Devices\n" +
      "3. Tap Link a Device\n" +
      "4. Scan the QR code shown in logs\n\n" +
      "✅ Once scanned, bot is ready!"
    );
  }
});

waClient.on("ready", () => {
  waReady = true;
  console.log("✅ WhatsApp is connected and ready!");
  if (alertChatId) sendTelegram("✅ *WhatsApp Connected!* Bot is ready to send messages.");
});

waClient.on("disconnected", () => {
  waReady = false;
  console.log("❌ WhatsApp disconnected!");
  if (alertChatId) sendTelegram("❌ *WhatsApp Disconnected!* Please restart the bot.");
});

waClient.on("loading_screen", (percent, message) => {
  console.log(`⏳ WhatsApp: ${message} (${percent}%)`);
});

waClient.on("authenticated", () => {
  console.log("🔑 WhatsApp authenticated! Waiting for ready...");
});

// Send a WhatsApp message
async function sendWhatsApp(phone, message) {
  try {
    if (!waReady) return false;
    // Format: 919876543210@c.us
    const chatId = `${phone}@c.us`;
    await waClient.sendMessage(chatId, message);
    return true;
  } catch (err) {
    console.error(`Failed to send to ${phone}:`, err.message);
    return false;
  }
}

// ── Telegram Menu ────────────────────────────────────────────
const MAIN_MENU = {
  reply_markup: {
    keyboard: [
      ["📤 Send Payment Reminders", "🔁 Send Follow-ups"],
      ["📋 View Pending Clients",   "➕ Add New Client"],
      ["📊 Monthly Report",         "🚀 Send All Pending"],
      ["📱 WhatsApp Status",        "❓ Help"],
    ],
    resize_keyboard: true,
  },
};

// conversation state per user
const userState = {};

tgBot.command("start", async (ctx) => {
  alertChatId = ctx.chat.id;
  await ctx.reply(
    `👋 Hello ${ctx.from.first_name}!\n\n` +
    `I'm your WhatsApp Automation Bot 🤖\n` +
    `Control your WhatsApp messages from here.\n\n` +
    `Current WhatsApp Status: ${waReady ? "✅ Connected" : "⏳ Connecting..."}\n\n` +
    `Choose an option 👇`,
    { ...MAIN_MENU }
  );
});

tgBot.on("message", async (ctx) => {
  const chatId = ctx.chat.id;
  const text   = ctx.message.text || "";
  alertChatId  = chatId;

  // ── Conversation flow for Add Client ────────────────────
  const state = userState[chatId];

  if (state) {
    await handleConversation(chatId, text, state);
    return;
  }

  // ── Main menu handlers ───────────────────────────────────
  if (text === "📤 Send Payment Reminders") {
    await handleSend(chatId, "payment");

  } else if (text === "🔁 Send Follow-ups") {
    await handleSend(chatId, "follow");

  } else if (text === "🚀 Send All Pending") {
    await handleSend(chatId, null);

  } else if (text === "📋 View Pending Clients") {
    await handleViewPending(chatId);

  } else if (text === "📊 Monthly Report") {
    await handleReport(chatId);

  } else if (text === "➕ Add New Client") {
    userState[chatId] = { step: "name" };
    await tgBot.api.sendMessage(chatId,
      "➕ *Add New Client*\n\nStep 1/4: Enter client's *full name*:",
      { parse_mode: "Markdown", reply_markup: { remove_keyboard: true } }
    );

  } else if (text === "📱 WhatsApp Status") {
    await tgBot.api.sendMessage(chatId,
      `📱 *WhatsApp Status*\n\n${waReady
        ? "✅ Connected and ready to send messages!"
        : "❌ Not connected. Check server logs for QR code."}`,
      { parse_mode: "Markdown", ...MAIN_MENU }
    );

  } else if (text === "❓ Help") {
    await tgBot.api.sendMessage(chatId,
      "❓ *Help Guide*\n\n" +
      "📤 *Send Payment Reminders* — Sends to all payment due clients\n\n" +
      "🔁 *Send Follow-ups* — Sends to all follow-up clients\n\n" +
      "🚀 *Send All Pending* — Sends ALL pending at once\n\n" +
      "📋 *View Pending* — See who hasn't been messaged\n\n" +
      "➕ *Add New Client* — Add client from Telegram\n\n" +
      "📊 *Monthly Report* — Check message count\n\n" +
      "📱 *WhatsApp Status* — Check if WhatsApp is connected\n\n" +
      "⏰ *Auto Schedule* — Runs every day at 10:00 AM automatically\n\n" +
      "💡 Phone numbers in sheet must include country code\n" +
      "Example: `919876543210` for India",
      { parse_mode: "Markdown", ...MAIN_MENU }
    );
  }
});

// ── Send Messages Handler ────────────────────────────────────
async function handleSend(chatId, type) {
  if (!waReady) {
    await tgBot.api.sendMessage(chatId,
      "❌ WhatsApp is not connected yet!\nPlease scan the QR code first.\nCheck /start for status.",
      MAIN_MENU
    );
    return;
  }

  const clients = await getPendingClients(type);
  if (!clients.length) {
    await tgBot.api.sendMessage(chatId, "✅ No pending clients right now!", MAIN_MENU);
    return;
  }

  await tgBot.api.sendMessage(chatId, `📤 Sending to ${clients.length} clients...`, MAIN_MENU);

  let sent = 0, failed = 0;
  for (const c of clients) {
    const phone = c.get("Phone");
    const msg   = buildMessage(c);
    const ok    = await sendWhatsApp(phone, msg);
    if (ok) { await updateStatus(phone, "Sent"); sent++; }
    else    { failed++; }
    await delay(2000); // 2 second gap to avoid WhatsApp ban
  }

  await tgBot.api.sendMessage(chatId,
    `✅ *Done!*\n📤 Sent: ${sent}\n❌ Failed: ${failed}`,
    { parse_mode: "Markdown", ...MAIN_MENU }
  );
}

// ── View Pending Handler ─────────────────────────────────────
async function handleViewPending(chatId) {
  const clients = await getPendingClients();
  if (!clients.length) {
    await tgBot.api.sendMessage(chatId, "✅ No pending clients!", MAIN_MENU);
    return;
  }

  let msg = `📋 *Pending Clients (${clients.length})*\n\n`;
  for (const c of clients) {
    msg +=
      `👤 *${c.get("Name")}*\n` +
      `📱 ${c.get("Phone")}\n` +
      `📝 ${c.get("Message Type")}\n` +
      `📅 Due: ${c.get("Due Date") || "N/A"}\n` +
      `─────────────\n`;
  }
  await tgBot.api.sendMessage(chatId, msg, { parse_mode: "Markdown", ...MAIN_MENU });
}

// ── Monthly Report Handler ───────────────────────────────────
async function handleReport(chatId) {
  const monthly  = await getMonthlyCount();
  const all      = await getAllClients();
  const pending  = all.filter((r) => r.get("Status")?.toLowerCase() === "pending").length;
  const pct      = Math.min(100, Math.round((monthly / 500) * 100)); // soft limit 500
  const bar      = "▓".repeat(Math.floor(pct / 10)) + "░".repeat(10 - Math.floor(pct / 10));

  await tgBot.api.sendMessage(chatId,
    `📊 *Monthly Report*\n\n` +
    `📤 Messages Sent: ${monthly}\n` +
    `[${bar}] ${pct}%\n\n` +
    `📋 Pending Clients: ${pending}\n` +
    `📱 WhatsApp: ${waReady ? "✅ Connected" : "❌ Disconnected"}\n\n` +
    `${monthly >= 800 ? "⚠️ High usage this month!" : "✅ Usage is healthy!"}`,
    { parse_mode: "Markdown", ...MAIN_MENU }
  );
}

// ── Add Client Conversation ──────────────────────────────────
async function handleConversation(chatId, text, state) {
  if (state.step === "name") {
    userState[chatId].name = text.trim();
    userState[chatId].step = "phone";
    await tgBot.api.sendMessage(chatId,
      "Step 2/4: Enter *phone number* with country code\nExample: `919876543210`",
      { parse_mode: "Markdown" }
    );

  } else if (state.step === "phone") {
    const phone = text.trim().replace("+", "").replace(/\s/g, "");
    if (!/^\d{10,15}$/.test(phone)) {
      await tgBot.api.sendMessage(chatId, "❌ Invalid number. Digits only with country code:");
      return;
    }
    userState[chatId].phone = phone;
    userState[chatId].step  = "type";
    await tgBot.api.sendMessage(chatId,
      "Step 3/4: Select *message type*:",
      {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [["Payment Due", "Follow Up"], ["General Reminder"]],
          resize_keyboard: true, one_time_keyboard: true,
        },
      }
    );

  } else if (state.step === "type") {
    userState[chatId].msgType = text.trim();
    userState[chatId].step    = "date";
    await tgBot.api.sendMessage(chatId,
      "Step 4/4: Enter *due date* (e.g. 2026-06-15) or type `None`:",
      { parse_mode: "Markdown", reply_markup: { remove_keyboard: true } }
    );

  } else if (state.step === "date") {
    const { name, phone, msgType } = userState[chatId];
    const dueDate = text.trim();
    await addClient(name, phone, msgType, dueDate);
    delete userState[chatId];

    await tgBot.api.sendMessage(chatId,
      `✅ *Client Added!*\n\n` +
      `👤 Name: ${name}\n📱 Phone: ${phone}\n📝 Type: ${msgType}\n📅 Due: ${dueDate}`,
      { parse_mode: "Markdown", ...MAIN_MENU }
    );
  }
}

// ── Start Everything ─────────────────────────────────────────
console.log("🚀 Starting bot...");

// Add error handlers
waClient.on("auth_failure", () => {
  console.error("❌ WhatsApp authentication failed!");
});

waClient.on("error", (err) => {
  console.error("❌ WhatsApp error:", err.message);
});

process.on("SIGINT", async () => {
  console.log("\n🛑 Shutting down gracefully...");
  await waClient.destroy();
  process.exit(0);
});

// Initialize everything
init(sendWhatsApp, sendTelegram);
startScheduler();

// Start WhatsApp client with timeout
console.log("📱 Initializing WhatsApp...");
let waInitTimeout;
waInitTimeout = setTimeout(() => {
  console.error("❌ WhatsApp initialization timeout (60s). Check Puppeteer/Chromium installation.");
  console.error("Try: npm install --force puppeteer");
}, 60000);

waClient.initialize()
  .then(() => {
    clearTimeout(waInitTimeout);
    console.log("✅ WhatsApp initialized successfully!");
  })
  .catch((err) => {
    clearTimeout(waInitTimeout);
    console.error("❌ Failed to initialize WhatsApp:", err.message);
    console.error("Troubleshooting: Check .wwebjs_auth folder permissions and Puppeteer installation");
    process.exit(1);
  });

// Start Telegram bot in background
tgBot.start().catch((err) => {
  console.error("❌ Failed to start Telegram bot:", err.message);
  process.exit(1);
});

console.log("🤖 Telegram bot is listening...");