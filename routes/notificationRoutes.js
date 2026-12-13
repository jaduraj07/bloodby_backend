const express = require("express");
const { sendToTokens } = require("../fcmService");

const router = express.Router();

// 1. Save / update a user's FCM token after login or token refresh
router.post("/users/fcm-token", async (req, res) => {
  try {
    const mobile = String(req.body.mobile || "").trim();
    const fcmToken = String(req.body.fcmToken || "").trim();

    if (!mobile || !fcmToken) {
      return res.status(400).json({ success: false, message: "mobile and fcmToken are required" });
    }

    // TODO: Update user record matching `mobile` with `fcmToken` in your DB
    // await db.updateUserByMobile(mobile, { fcmToken, updatedAt: new Date() });

    return res.status(200).json({ success: true, message: "FCM token registered" });
  } catch (err) {
    console.error("POST /api/users/fcm-token error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// 2. Recipient sends a blood request -> notify matching eligible donors
router.post("/requests", async (req, res) => {
  try {
    const { recipientMobile, recipientName, bloodGroup, hospitalName, unitsNeeded } = req.body;

    if (!recipientMobile || !bloodGroup || !hospitalName) {
      return res.status(400).json({ success: false, message: "Missing required request fields" });
    }

    // TODO: Save new request in your DB and get its generated ID
    const createdRequest = {
      requestId: String(Date.now()),
      recipientMobile: String(recipientMobile).trim(),
      recipientName: String(recipientName || "A patient").trim(),
      bloodGroup: String(bloodGroup).trim().toUpperCase(),
      hospitalName: String(hospitalName).trim(),
      unitsNeeded: Number(unitsNeeded || 1),
      status: "OPEN",
    };

    // TODO: Query donors where bloodGroup matches, isAvailable === true, mobile !== recipientMobile, and fcmToken exists
    const matchingDonors = []; // e.g., await db.findMatchingDonors(createdRequest.bloodGroup, createdRequest.recipientMobile)
    const donorTokens = matchingDonors.map((d) => d.fcmToken).filter(Boolean);

    await sendToTokens({
      tokens: donorTokens,
      title: `Urgent ${createdRequest.bloodGroup} Blood Needed`,
      body: `${createdRequest.hospitalName} needs ${createdRequest.unitsNeeded} unit(s) of ${createdRequest.bloodGroup} blood.`,
      data: {
        eventType: "REQUEST_SENT",
        requestId: createdRequest.requestId,
        bloodGroup: createdRequest.bloodGroup,
        hospitalName: createdRequest.hospitalName,
      },
      onInvalidToken: async (badToken) => {
        // TODO: Clear badToken from donor record in your DB
        // await db.clearFcmToken(badToken);
      },
    });

    return res.status(201).json({
      success: true,
      message: "Blood request created and donors notified",
      request: createdRequest,
    });
  } catch (err) {
    console.error("POST /api/requests error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// 3. Donor accepts a blood request -> notify the recipient who created it
router.post("/requests/:requestId/accept", async (req, res) => {
  try {
    const requestId = String(req.params.requestId || "").trim();
    const donorMobile = String(req.body.donorMobile || "").trim();
    const donorName = String(req.body.donorName || "A donor").trim();

    if (!requestId || !donorMobile) {
      return res.status(400).json({ success: false, message: "requestId and donorMobile are required" });
    }

    // TODO: Fetch request by requestId, verify it is still OPEN, and mark it ACCEPTED by donorMobile
    const bloodRequest = null; // e.g., await db.getRequestById(requestId)
    if (!bloodRequest) {
      return res.status(404).json({ success: false, message: "Blood request not found" });
    }

    // TODO: Fetch recipient user record by bloodRequest.recipientMobile to get their fcmToken
    const recipient = null; // e.g., await db.getUserByMobile(bloodRequest.recipientMobile)

    if (recipient && recipient.fcmToken) {
      await sendToTokens({
        tokens: [recipient.fcmToken],
        title: `Donor Accepted Your ${bloodRequest.bloodGroup} Request`,
        body: `${donorName} (${donorMobile}) accepted your request at ${bloodRequest.hospitalName}.`,
        data: {
          eventType: "REQUEST_ACCEPTED",
          requestId: requestId,
          donorMobile: donorMobile,
          donorName: donorName,
        },
        onInvalidToken: async (badToken) => {
          // TODO: Clear badToken from recipient record in your DB
          // await db.clearFcmToken(badToken);
        },
      });
    }

    return res.status(200).json({
      success: true,
      message: "Request accepted and recipient notified",
    });
  } catch (err) {
    console.error("POST /api/requests/:requestId/accept error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;