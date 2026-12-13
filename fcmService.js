const admin = require("firebase-admin");

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
    }),
  });
}

async function sendToTokens({ tokens, title, body, data = {}, onInvalidToken }) {
  const uniqueTokens = [...new Set((tokens || []).filter((t) => typeof t === "string" && t.trim()))];
  if (uniqueTokens.length === 0) {
    return { successCount: 0, failureCount: 0 };
  }

  const stringData = Object.fromEntries(
    Object.entries(data).map(([key, value]) => [String(key), String(value ?? "")])
  );

  let successCount = 0;
  let failureCount = 0;
  const CHUNK_SIZE = 500;

  for (let i = 0; i < uniqueTokens.length; i += CHUNK_SIZE) {
    const batch = uniqueTokens.slice(i, i + CHUNK_SIZE);

    const message = {
      notification: { title, body },
      data: stringData,
      android: {
        priority: "high",
        notification: {
          channelId: "urgent_blood_requests",
          sound: "default",
        },
      },
      tokens: batch,
    };

    const response = await admin.messaging().sendEachForMulticast(message);
    successCount += response.successCount;
    failureCount += response.failureCount;

    for (let idx = 0; idx < response.responses.length; idx++) {
      const item = response.responses[idx];
      if (!item.success) {
        const code = item.error && item.error.code;
        if (code === "messaging/registration-token-not-registered" && typeof onInvalidToken === "function") {
          await onInvalidToken(batch[idx]);
        } else {
          console.error("FCM delivery error:", code, item.error);
        }
      }
    }
  }

  return { successCount, failureCount };
}

module.exports = { sendToTokens };