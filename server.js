import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import admin from "firebase-admin";
import db from "./db.js";
import { FAQS } from "./bloodby_dataset.js";
import nodemailer from "nodemailer";
import crypto from "crypto";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "1mb" }));

// =====================================
// GEMINI AI CONFIGURATION
// =====================================

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));


// =====================================
// FIREBASE ADMIN / PUSH NOTIFICATIONS
// =====================================

let firebaseReady = false;

if (
  process.env.FIREBASE_PROJECT_ID &&
  process.env.FIREBASE_CLIENT_EMAIL &&
  process.env.FIREBASE_PRIVATE_KEY
) {
  try {
    if (admin.apps.length === 0) {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n")
        })
      });
    }

    firebaseReady = true;
    console.log("Firebase Admin initialized successfully.");
  } catch (error) {
    console.error("Firebase Admin initialization failed:", error.message);
  }
} else {
  console.warn("Firebase Admin not initialized: Firebase environment variables are missing.");
}

async function sendPushNotification(mobile, title, body) {
  if (!firebaseReady) {
    console.warn("Push notification skipped: Firebase Admin is not initialized.");
    return;
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [rows] = await connection.execute(
      "SELECT fcm_token FROM user_fcm_tokens WHERE mobile = ?",
      [String(mobile).trim()]
    );

    if (rows.length === 0 || !rows[0].fcm_token) {
      console.log("No FCM token found for mobile:", mobile);
      return;
    }

    await admin.messaging().send({
      token: rows[0].fcm_token,
      notification: { title, body },
      android: {
        priority: "high",
        notification: { channelId: "bloodby_notifications" }
      },
      data: {
        title: String(title),
        body: String(body)
      }
    });

    console.log("Push notification sent to:", mobile);
  } catch (error) {
    console.error("Push notification failed:", error.message);
  } finally {
    if (connection) connection.release();
  }
}

// Register or refresh the logged-in user's FCM token.
app.post("/api/fcm-token", async (req, res) => {
  const mobile = String(req.body.mobile || "").trim();
  const fcmToken = String(req.body.fcm_token || "").trim();

  if (!mobile || !fcmToken) {
    return res.status(400).json({
      success: false,
      message: "Mobile number and FCM token are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [users] = await connection.execute(
      "SELECT mobile FROM signup WHERE mobile = ?",
      [mobile]
    );

    if (users.length === 0) {
      return res.status(404).json({
        success: false,
        message: "User account not found"
      });
    }

    await connection.execute(
      `INSERT INTO user_fcm_tokens (mobile, fcm_token)
      VALUES (?, ?)
      ON DUPLICATE KEY UPDATE
      fcm_token = VALUES(fcm_token),
      updated_at = CURRENT_TIMESTAMP`,
      [mobile, fcmToken]
    );

    return res.status(200).json({
      success: true,
      message: "FCM token registered successfully"
    });
  } catch (error) {
    console.error("FCM token registration error:", error);
    return res.status(500).json({
      success: false,
      message: "Could not register FCM token"
    });
  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// HOME API
// =====================================

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "BloodBy Backend is running!",
    services: {
      database: "Aiven MySQL",
      chatbot: "Gemini AI",
      login: "Available",
      registration: "Available",
      profile: "Available",
      donors: "Available",
      donorRequests: "Available",
      pushNotifications: firebaseReady ? "Available" : "Not configured"
    }
  });
});

// =====================================
// DATABASE TEST API
// =====================================

app.get("/api/db-test", async (req, res) => {
  let connection;

  try {
    connection = await db.getConnection();

    const [rows] = await connection.execute(
      `SELECT DATABASE() AS database_name,
      VERSION() AS mysql_version`
    );

    return res.status(200).json({
      success: true,
      message: "Database connected successfully",
      database: rows[0].database_name,
      mysqlVersion: rows[0].mysql_version
    });

  } catch (error) {
    console.error("Database test error:", error);

    return res.status(500).json({
      success: false,
      message: "Database connection failed"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// LOGIN API
// =====================================

app.post("/api/login", async (req, res) => {
  const { mobile, password } = req.body;

  if (!mobile || !password) {
    return res.status(400).json({
      success: false,
      message: "Mobile number and password are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [users] = await connection.execute(
      `SELECT username, mobile
      FROM signup
      WHERE mobile = ? AND password = ?`,
      [mobile, password]
    );

    if (users.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Invalid mobile number or password"
      });
    }

    const user = users[0];

    await connection.execute(
      "UPDATE signup SET is_online = 1 WHERE mobile = ?",
      [mobile]
    );

    return res.status(200).json({
      success: true,
      message: "Login successful",
      username: user.username,
      mobile: user.mobile
    });

  } catch (error) {
    console.error("Login API error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error. Please try again."
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// REGISTRATION API
// =====================================

app.post("/api/register", async (req, res) => {
  const {
    username,
    mobile,
    gmail,
    dob,
    gender,
    blood_group,
    state,
    district,
    pincode,
    password,
    confirm_password
  } = req.body;

  if (
    !username || !mobile || !gmail || !dob ||
    !gender || !blood_group || !state ||
    !district || !pincode || !password ||
    !confirm_password
  ) {
    return res.status(400).json({
      success: false,
      message: "Please fill all required fields"
    });
  }

  if (!/^\d{10}$/.test(String(mobile).trim())) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid 10-digit mobile number"
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob))) {
    return res.status(400).json({
      success: false,
      message: "Date of birth must use YYYY-MM-DD format"
    });
  }

  if (String(password).length < 6) {
    return res.status(400).json({
      success: false,
      message: "Password must be at least 6 characters"
    });
  }

  if (password !== confirm_password) {
    return res.status(400).json({
      success: false,
      message: "Passwords do not match"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [existingUsers] = await connection.execute(
      `SELECT mobile, gmail
      FROM signup
      WHERE mobile = ? OR gmail = ?`,
      [
        String(mobile).trim(),
        String(gmail).trim()
      ]
    );

    if (existingUsers.length > 0) {
      const mobileExists = existingUsers.some(
        user => String(user.mobile) === String(mobile).trim()
      );

      const gmailExists = existingUsers.some(
        user => String(user.gmail).toLowerCase() ===
        String(gmail).trim().toLowerCase()
      );

      return res.status(409).json({
        success: false,
        message: mobileExists
          ? "Mobile number is already registered"
          : gmailExists
          ? "Email is already registered"
          : "Account already exists"
      });
    }

    await connection.execute(
      `INSERT INTO signup
      (
        username,
        mobile,
        gmail,
        dob,
        gender,
        blood_group,
        state,
        district,
        pincode,
        password,
        confirm_password
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(username).trim(),
        String(mobile).trim(),
        String(gmail).trim(),
        dob,
        gender,
        blood_group,
        String(state).trim(),
        String(district).trim(),
        String(pincode).trim(),
        password,
        confirm_password
      ]
    );

    return res.status(201).json({
      success: true,
      message: "Registration successful"
    });

  } catch (error) {
    console.error("Registration API error:", error);

    return res.status(500).json({
      success: false,
      message: "Registration failed. Please try again."
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// GET PROFILE API
// =====================================

app.get("/api/profile/:mobile", async (req, res) => {
  const mobile = req.params.mobile;

  let connection;

  try {
    connection = await db.getConnection();

    const [users] = await connection.execute(
      `SELECT username, mobile, gmail, dob, gender,
      blood_group, state, district, pincode,
      is_donor, is_online, is_available,
      latitude, longitude
      FROM signup
      WHERE mobile = ?`,
      [mobile]
    );

    if (users.length === 0) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Profile loaded successfully",
      user: users[0]
    });

  } catch (error) {
    console.error("Profile API error:", error);

    return res.status(500).json({
      success: false,
      message: "Profile loading failed"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// UPDATE PROFILE API
// =====================================

app.put("/api/profile/:mobile", async (req, res) => {
  const originalMobile = req.params.mobile;

  const {
    username,
    mobile,
    dob,
    blood_group,
    state,
    district,
    pincode
  } = req.body;

  if (
    !username || !mobile || !dob ||
    !blood_group || !state || !district || !pincode
  ) {
    return res.status(400).json({
      success: false,
      message: "Please fill all profile fields"
    });
  }

  if (!/^\d{10,15}$/.test(String(mobile).trim())) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid mobile number"
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob))) {
    return res.status(400).json({
      success: false,
      message: "Date of birth must use YYYY-MM-DD format"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [existingUser] = await connection.execute(
      "SELECT mobile FROM signup WHERE mobile = ?",
      [originalMobile]
    );

    if (existingUser.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Original user account not found"
      });
    }

    const [duplicateUser] = await connection.execute(
      `SELECT mobile FROM signup
      WHERE mobile = ? AND mobile <> ?`,
      [mobile, originalMobile]
    );

    if (duplicateUser.length > 0) {
      return res.status(409).json({
        success: false,
        message: "This mobile number is already registered"
      });
    }

    await connection.execute(
      `UPDATE signup
      SET username = ?,
      mobile = ?,
      dob = ?,
      blood_group = ?,
      state = ?,
      district = ?,
      pincode = ?
      WHERE mobile = ?`,
      [
        username.trim(),
        String(mobile).trim(),
        dob,
        blood_group,
        state,
        district,
        String(pincode).trim(),
        originalMobile
      ]
    );

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      mobile: String(mobile).trim()
    });

  } catch (error) {
    console.error("Update profile API error:", error);

    return res.status(500).json({
      success: false,
      message: "Profile update failed"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// DONOR STATUS API
// =====================================

app.patch("/api/profile/donor-status", async (req, res) => {
  const { mobile, is_donor } = req.body;

  if (
    !mobile ||
    (Number(is_donor) !== 0 && Number(is_donor) !== 1)
  ) {
    return res.status(400).json({
      success: false,
      message: "Mobile and valid donor status are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [result] = await connection.execute(
      `UPDATE signup
      SET is_donor = ?,
      is_available = ?
      WHERE mobile = ?`,
      [
        Number(is_donor),
        Number(is_donor),
        mobile
      ]
    );

    if (result.affectedRows === 0) {
      const [users] = await connection.execute(
        "SELECT mobile FROM signup WHERE mobile = ?",
        [mobile]
      );

      if (users.length === 0) {
        return res.status(404).json({
          success: false,
          message: "User account not found"
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: Number(is_donor) === 1
        ? "Donor availability enabled"
        : "Donor availability disabled",
      is_donor: Number(is_donor)
    });

  } catch (error) {
    console.error("Donor status API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update donor status"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// GET DONORS API
// =====================================

app.get("/api/donors", async (req, res) => {
  let connection;

  try {
    const bloodGroup = String(
      req.query.blood_group || ""
    ).trim();

    connection = await db.getConnection();

    let sql = `
      SELECT username, mobile, blood_group,
      latitude, longitude, is_online
      FROM signup
      WHERE is_donor = 1
      AND latitude IS NOT NULL
      AND longitude IS NOT NULL
    `;

    const params = [];

    if (bloodGroup && bloodGroup.toUpperCase() !== "ALL") {
      sql += " AND UPPER(TRIM(blood_group)) = ?";
      params.push(bloodGroup.toUpperCase());
    }

    const [donors] = await connection.execute(sql, params);

    return res.status(200).json({
      success: true,
      message: "Donors loaded successfully",
      donors: donors
    });

  } catch (error) {
    console.error("Get donors API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load donors"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// SEND DONOR REQUEST API
// =====================================

app.post("/api/donor-requests", async (req, res) => {
  const patientMobile = String(
    req.body.patient_mobile || ""
  ).trim();

  const donorMobile = String(
    req.body.donor_mobile || ""
  ).trim();

  if (!patientMobile || !donorMobile) {
    return res.status(400).json({
      success: false,
      message: "Patient and donor mobile numbers are required"
    });
  }

  if (patientMobile === donorMobile) {
    return res.status(400).json({
      success: false,
      message: "You cannot send a request to yourself"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [patients] = await connection.execute(
      `SELECT username, blood_group
      FROM signup
      WHERE mobile = ?`,
      [patientMobile]
    );

    if (patients.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Patient account not found"
      });
    }

    const [donors] = await connection.execute(
      `SELECT mobile, is_donor, is_online
      FROM signup
      WHERE mobile = ?`,
      [donorMobile]
    );

    if (
      donors.length === 0 ||
      Number(donors[0].is_donor) !== 1
    ) {
      return res.status(404).json({
        success: false,
        message: "Donor account not found"
      });
    }

    if (Number(donors[0].is_online) !== 1) {
      return res.status(400).json({
        success: false,
        message: "This donor is currently unavailable"
      });
    }

    const [existing] = await connection.execute(
      `SELECT request_id
      FROM donor_request
      WHERE patient_mobile = ?
      AND donor_mobile = ?
      AND status = 'PENDING'`,
      [patientMobile, donorMobile]
    );

    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        message: "You already have a pending request for this donor"
      });
    }

    const patient = patients[0];

    const [insertResult] = await connection.execute(
      `INSERT INTO donor_request
      (patient_mobile, donor_mobile, patient_name,
      patient_blood_group, status)
      VALUES (?, ?, ?, ?, 'PENDING')`,
      [
        patientMobile,
        donorMobile,
        patient.username,
        patient.blood_group || ""
      ]
    );

    // Notify the donor about the new request.
    await sendPushNotification(
      donorMobile,
      "New blood donation request",
      `${patient.username} has sent you a blood donation request.`
    );

    return res.status(201).json({
      success: true,
      message: "Donor request sent successfully",
      request_id: insertResult.insertId
    });

  } catch (error) {
    console.error("Send donor request API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not send donor request"
    });

  } finally {
    if (connection) connection.release();
  }
});


// =====================================
// GET REQUESTS RECEIVED BY A DONOR
// =====================================

app.get("/api/donor-requests/:donorMobile", async (req, res) => {
    const donorMobile = String(req.params.donorMobile || "").trim();

    if (!donorMobile) {
        return res.status(400).json({
            success: false,
            message: "Donor mobile number is required"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();

        const [requests] = await connection.execute(
            `SELECT
                request_id,
                patient_mobile,
                donor_mobile,
                patient_name,
                patient_blood_group,
                status,
                created_at,
                meeting_latitude,
                meeting_longitude,
                meeting_address
             FROM donor_request
             WHERE donor_mobile = ?
             ORDER BY created_at DESC`,
            [donorMobile]
        );

        return res.status(200).json({
            success: true,
            message: "Donor requests loaded successfully",
            requests: requests
        });

    } catch (error) {
        console.error("Get donor requests API error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not load donor requests"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
});



// =====================================
// SAVE FIXED MEETING LOCATION
// =====================================

app.post("/api/donor-requests/:requestId/meeting-location",
async (req, res) => {

    const requestId = Number(req.params.requestId);
    const donorMobile = String(req.body.donor_mobile || "").trim();

    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);
    const address = String(req.body.address || "").trim();

    if (
        !Number.isInteger(requestId) ||
        requestId <= 0 ||
        !donorMobile ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180 ||
        !address
    ) {
        return res.status(400).json({
            success: false,
            message: "Invalid meeting location details"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();

        // Verify that this donor owns an accepted request.
        const [requests] = await connection.execute(
            `SELECT request_id
             FROM donor_request
             WHERE request_id = ?
               AND donor_mobile = ?
               AND status = 'ACCEPTED'`,
            [requestId, donorMobile]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Accepted donor request not found"
            });
        }

        // Save or update the meeting location.
        await connection.execute(
            `UPDATE donor_request
             SET meeting_latitude = ?,
                 meeting_longitude = ?,
                 meeting_address = ?
             WHERE request_id = ?
               AND donor_mobile = ?
               AND status = 'ACCEPTED'`,
            [
                latitude,
                longitude,
                address,
                requestId,
                donorMobile
            ]
        );

        return res.status(200).json({
            success: true,
            message: "Meeting location saved successfully"
        });

    } catch (error) {
        console.error("Save meeting location error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not save meeting location"
        });

    } finally {
        if (connection) connection.release();
    }
});


// =====================================
// GET REQUESTS SENT BY A PATIENT
// =====================================

app.get("/api/patient-requests/:patientMobile", async (req, res) => {
  const patientMobile = String(
    req.params.patientMobile || ""
  ).trim();

  if (!patientMobile) {
    return res.status(400).json({
      success: false,
      message: "Patient mobile number is required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [requests] = await connection.execute(
    `SELECT
        dr.request_id,
        dr.patient_mobile,
        dr.donor_mobile,
        dr.patient_name,
        dr.patient_blood_group,
        dr.status,
        dr.created_at,
        dr.meeting_latitude,
        dr.meeting_longitude,
        dr.meeting_address,
        s.username AS donor_name,
        s.blood_group AS donor_blood_group,
        s.is_online AS donor_is_online
     FROM donor_request dr
     LEFT JOIN signup s
        ON s.mobile = dr.donor_mobile
     WHERE dr.patient_mobile = ?
     ORDER BY dr.created_at DESC`,
    [patientMobile]
);

    return res.status(200).json({
      success: true,
      message: "Patient requests loaded successfully",
      requests: requests
    });

  } catch (error) {
    console.error("Get patient requests API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load sent requests"
    });

  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// =====================================
// ACCEPT OR REJECT DONOR REQUEST
// =====================================

app.post("/api/donor-requests/:requestId/status", async (req, res) => {
  const requestId = Number(req.params.requestId);

  const donorMobile = String(
    req.body.donor_mobile || ""
  ).trim();

  const status = String(
    req.body.status || ""
  ).toUpperCase();

  if (!Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Invalid request ID"
    });
  }

  if (
    !donorMobile ||
    !["ACCEPTED", "REJECTED"].includes(status)
  ) {
    return res.status(400).json({
      success: false,
      message: "Donor mobile and valid status are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [requestRows] = await connection.execute(
      `SELECT patient_mobile
      FROM donor_request
      WHERE request_id = ?
      AND donor_mobile = ?
      AND status = 'PENDING'`,
      [requestId, donorMobile]
    );

    if (requestRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pending request not found"
      });
    }

    const patientMobile = requestRows[0].patient_mobile;

    const [result] = await connection.execute(
      `UPDATE donor_request
      SET status = ?
      WHERE request_id = ?
      AND donor_mobile = ?
      AND status = 'PENDING'`,
      [status, requestId, donorMobile]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Pending request not found"
      });
    }

    // Notify the patient about the donor's decision.
    await sendPushNotification(
      patientMobile,
      status === "ACCEPTED"
        ? "Donation request accepted"
        : "Donation request rejected",
      status === "ACCEPTED"
        ? "The donor has accepted your blood donation request."
        : "The donor has rejected your blood donation request."
    );

    return res.status(200).json({
      success: true,
      message: status === "ACCEPTED"
        ? "Donor request accepted"
        : "Donor request rejected"
    });

  } catch (error) {
    console.error("Update donor request API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update donor request"
    });

  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// GEMINI AI CHATBOT API
// =====================================


app.post("/chat", async (req, res) => {
  try {
    const message = String(req.body?.message || "").trim();

    if (!message) {
      return res.status(400).json({
        success: false,
        error: "Message is required"
      });
    }

    const normalizedMessage = message
      .toLowerCase()
      .replace(/[^a-z0-9\s+]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Simple greeting responses
    const greetings = ["hi", "hello", "hey", "good morning", "good evening"];

    if (greetings.includes(normalizedMessage)) {
      const reply =
        "Hello! 👋 I'm BloodBy, your blood donation assistant. How can I help you today?";

      return res.status(200).json({
        success: true,
        reply,
        response: reply,
        output_text: reply
      });
    }

    // Find the best matching dataset entry
    let bestMatch = null;
    let highestScore = 0;

    for (const faq of FAQS) {
      let score = 0;

      // Exact question match
      const normalizedQuestion = faq.question.toLowerCase();

      if (normalizedMessage === normalizedQuestion) {
        score += 10;
      }

      // Match keywords and phrases
      for (const keyword of faq.keywords) {
        const normalizedKeyword = keyword.toLowerCase();

        if (normalizedMessage.includes(normalizedKeyword)) {
          score += normalizedKeyword.includes(" ")
            ? normalizedKeyword.split(" ").length * 3
            : 2;
        }
      }

      // Match important words from the question
      const questionWords = normalizedQuestion.split(/\s+/);
      const messageWords = normalizedMessage.split(/\s+/);

      for (const word of questionWords) {
        if (word.length > 3 && messageWords.includes(word)) {
          score += 1;
        }
      }

      if (score > highestScore) {
        highestScore = score;
        bestMatch = faq;
      }
    }

    // Only return an answer when the match is reasonably strong
    if (bestMatch && highestScore >= 3) {
      const reply = bestMatch.answer;

      console.log(
        `Dataset match: ${bestMatch.category} - ${bestMatch.question}`
      );

      return res.status(200).json({
        success: true,
        reply,
        response: reply,
        output_text: reply,
        category: bestMatch.category
      });
    }

    // No suitable answer found
    const reply =
      "Sorry, I don't have an answer for that question yet. Please try asking about blood groups, donor eligibility, the donation process, preparation, aftercare or BloodBy app features.";

    return res.status(200).json({
      success: true,
      reply,
      response: reply,
      output_text: reply,
      category: "General"
    });

  } catch (error) {
    console.error("Dataset chatbot error:", error);

    return res.status(500).json({
      success: false,
      error: "Chatbot service is temporarily unavailable. Please try again."
    });
  }
});



// =====================================
// LOGOUT API
// =====================================

app.post("/api/logout", async (req, res) => {
  const mobile = String(req.body?.mobile || "").trim();

  if (!mobile) {
    return res.status(400).json({
      success: false,
      message: "Mobile number is required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [users] = await connection.execute(
      "SELECT mobile FROM signup WHERE mobile = ?",
      [mobile]
    );

    if (users.length === 0) {
      return res.status(404).json({
        success: false,
        message: "User account not found"
      });
    }

    await connection.execute(
      "UPDATE signup SET is_online = 0 WHERE mobile = ?",
      [mobile]
    );

    return res.status(200).json({
      success: true,
      message: "Logged out successfully"
    });

  } catch (error) {
    console.error("Logout API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update online status"
    });

  } finally {
    if (connection) {
      connection.release();
    }
  }
});


// =====================================
// GMAIL OTP PASSWORD RECOVERY
// =====================================

const otpSecret = process.env.OTP_SECRET || "";
const mailerReady = Boolean(
  process.env.SMTP_USER && process.env.SMTP_APP_PASSWORD && otpSecret.length >= 32
);
const mailer = mailerReady ? nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: Number(process.env.SMTP_PORT || 465),
  secure: Number(process.env.SMTP_PORT || 465) === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_APP_PASSWORD
  }
}) : null;

function normalizeGmail(value) {
  return String(value || "").trim().toLowerCase();
}

function hashRecoveryValue(value) {
  return crypto.createHmac("sha256", otpSecret).update(String(value)).digest("hex");
}

function safeHashEqual(a, b) {
  if (!a || !b || String(a).length !== String(b).length) return false;
  return crypto.timingSafeEqual(Buffer.from(String(a), "hex"), Buffer.from(String(b), "hex"));
}

// Request a six-digit OTP. The response does not reveal whether an account exists.
app.post("/api/forgot-password/request-otp", async (req, res) => {
  const gmail = normalizeGmail(req.body?.gmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gmail)) {
    return res.status(400).json({ success: false, message: "Enter a valid Gmail address" });
  }
  if (!mailerReady) {
    return res.status(503).json({ success: false, message: "Email service is not configured on the server" });
  }

  let connection;
  try {
    connection = await db.getConnection();
    const [users] = await connection.execute(
      "SELECT gmail FROM signup WHERE LOWER(TRIM(gmail)) = ? LIMIT 1", [gmail]
    );

    if (users.length > 0) {
      const [previous] = await connection.execute(
        "SELECT last_sent_at, (last_sent_at IS NOT NULL AND TIMESTAMPDIFF(SECOND, last_sent_at, NOW()) < 60) AS cooling_down FROM password_reset_otp WHERE gmail = ?",
        [gmail]
      );
      if (previous.length && Number(previous[0].cooling_down) === 1) {
        return res.status(429).json({ success: false, message: "Please wait 60 seconds before requesting another OTP" });
      }

      const otp = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      const otpHash = hashRecoveryValue(otp);
      await connection.execute(
        `INSERT INTO password_reset_otp
          (gmail, otp_hash, otp_expires_at, last_sent_at, attempts, reset_token_hash, reset_expires_at)
         VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 5 MINUTE), NOW(), 0, NULL, NULL)
         ON DUPLICATE KEY UPDATE otp_hash = VALUES(otp_hash),
          otp_expires_at = VALUES(otp_expires_at), last_sent_at = NOW(), attempts = 0,
          reset_token_hash = NULL, reset_expires_at = NULL`,
        [gmail, otpHash]
      );

      try {
        await mailer.sendMail({
          from: `BloodBy <${process.env.SMTP_USER}>`,
          to: gmail,
          subject: "Your BloodBy password reset OTP",
          text: `Your BloodBy password reset OTP is ${otp}. It expires in 5 minutes. Do not share this code with anyone.`,
          html: `<div style="font-family:Arial,sans-serif"><h2>BloodBy password reset</h2><p>Your verification code is:</p><h1 style="letter-spacing:8px;color:#ef233c">${otp}</h1><p>This code expires in 5 minutes. Do not share it with anyone.</p></div>`
        });
      } catch (mailError) {
        console.error("Password reset email error:", mailError.message);
        await connection.execute("DELETE FROM password_reset_otp WHERE gmail = ?", [gmail]);
        return res.status(502).json({ success: false, message: "Could not send email. Please try again later." });
      }
    }

    return res.status(200).json({
      success: true,
      message: "If this Gmail is registered, a verification code has been sent. Check your inbox and spam folder."
    });
  } catch (error) {
    console.error("Request password OTP error:", error);
    return res.status(500).json({ success: false, message: "Could not process the request" });
  } finally {
    if (connection) connection.release();
  }
});

// Verify OTP and issue a short-lived, single-use reset token.
app.post("/api/forgot-password/verify-otp", async (req, res) => {
  const gmail = normalizeGmail(req.body?.gmail);
  const otp = String(req.body?.otp || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gmail) || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ success: false, message: "Enter a valid Gmail address and 6-digit OTP" });
  }
  if (!mailerReady) return res.status(503).json({ success: false, message: "Email service is not configured" });

  let connection;
  try {
    connection = await db.getConnection();
    const [rows] = await connection.execute(
      `SELECT otp_hash, otp_expires_at, attempts,
       (otp_expires_at > NOW()) AS is_valid_time
       FROM password_reset_otp WHERE gmail = ?`, [gmail]
    );
    if (!rows.length || Number(rows[0].is_valid_time) !== 1 || Number(rows[0].attempts) >= 5) {
      return res.status(400).json({ success: false, message: "OTP is invalid or expired. Request a new OTP." });
    }

    const submittedHash = hashRecoveryValue(otp);
    if (!safeHashEqual(rows[0].otp_hash, submittedHash)) {
      await connection.execute("UPDATE password_reset_otp SET attempts = attempts + 1 WHERE gmail = ?", [gmail]);
      return res.status(400).json({ success: false, message: "Incorrect OTP. Please try again." });
    }

    const resetToken = crypto.randomBytes(32).toString("hex");
    const resetTokenHash = hashRecoveryValue(resetToken);
    await connection.execute(
      `UPDATE password_reset_otp
       SET otp_hash = NULL, otp_expires_at = NULL,
           reset_token_hash = ?, reset_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE)
       WHERE gmail = ?`, [resetTokenHash, gmail]
    );
    return res.status(200).json({ success: true, message: "OTP verified successfully", reset_token: resetToken });
  } catch (error) {
    console.error("Verify password OTP error:", error);
    return res.status(500).json({ success: false, message: "Could not verify OTP" });
  } finally {
    if (connection) connection.release();
  }
});

// Update the existing legacy password columns so current /api/login keeps working.
app.post("/api/forgot-password/reset", async (req, res) => {
  const gmail = normalizeGmail(req.body?.gmail);
  const resetToken = String(req.body?.reset_token || "").trim();
  const newPassword = String(req.body?.new_password || "");
  const confirmPassword = String(req.body?.confirm_password || "");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gmail) || !resetToken || resetToken.length !== 64) {
    return res.status(400).json({ success: false, message: "Invalid password reset session" });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ success: false, message: "Password must contain at least 6 characters" });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ success: false, message: "Passwords do not match" });
  }
  if (!mailerReady) return res.status(503).json({ success: false, message: "Password recovery is not configured" });

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [tokens] = await connection.execute(
      `SELECT reset_token_hash, (reset_expires_at > NOW()) AS is_valid_time
       FROM password_reset_otp WHERE gmail = ? FOR UPDATE`, [gmail]
    );
    const submittedHash = hashRecoveryValue(resetToken);
    if (!tokens.length || Number(tokens[0].is_valid_time) !== 1 ||
        !safeHashEqual(tokens[0].reset_token_hash, submittedHash)) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: "Reset link expired or invalid. Verify your OTP again." });
    }

    const [updateResult] = await connection.execute(
      `UPDATE signup SET password = ?, confirm_password = ?
       WHERE LOWER(TRIM(gmail)) = ?`, [newPassword, confirmPassword, gmail]
    );
    if (updateResult.affectedRows === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    await connection.execute("DELETE FROM password_reset_otp WHERE gmail = ?", [gmail]);
    await connection.commit();
    return res.status(200).json({ success: true, message: "Password reset successfully. Please log in." });
  } catch (error) {
    if (connection) await connection.rollback();
    console.error("Reset password error:", error);
    return res.status(500).json({ success: false, message: "Could not reset password" });
  } finally {
    if (connection) connection.release();
  }
});


// =====================================
// UNKNOWN API ROUTE HANDLER
// KEEP THIS AT THE END OF ALL API ROUTES
// =====================================

// =====================================
// GMAIL OTP PASSWORD RECOVERY
// =====================================

const OTP_SECRET = process.env.OTP_SECRET;

function hashRecoveryValue(value) {
    if (!OTP_SECRET) {
        throw new Error("OTP_SECRET is not configured");
    }

    return crypto
        .createHmac("sha256", OTP_SECRET)
        .update(String(value))
        .digest("hex");
}

function validGmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// -------------------------------------
// 1. REQUEST OTP
// -------------------------------------

app.post("/api/forgot-password/request-otp", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();

    if (!validGmail(gmail)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid Gmail address"
        });
    }

    if (
        !process.env.SMTP_USER ||
        !process.env.SMTP_APP_PASSWORD ||
        !process.env.OTP_SECRET
    ) {
        return res.status(500).json({
            success: false,
            message: "Email service is not configured"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();

        // Find registered account.
        const [users] = await connection.execute(
            "SELECT gmail FROM signup WHERE LOWER(gmail) = ?",
            [gmail]
        );

        // Generic response prevents account enumeration.
        if (users.length === 0) {
            return res.status(200).json({
                success: true,
                message: "If this email is registered, an OTP will be sent."
            });
        }

        // Enforce 60-second resend cooldown.
        const [existing] = await connection.execute(
            `SELECT gmail FROM password_reset_otp
             WHERE gmail = ?
             AND last_sent_at > DATE_SUB(NOW(), INTERVAL 60 SECOND)`,
            [gmail]
        );

        if (existing.length > 0) {
            return res.status(429).json({
                success: false,
                message: "Please wait 60 seconds before requesting another OTP."
            });
        }

        // Generate a secure six-digit OTP.
        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = hashRecoveryValue(otp);

        const transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST || "smtp.gmail.com",
            port: Number(process.env.SMTP_PORT || 465),
            secure: true,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_APP_PASSWORD
            }
        });

        // Send OTP email.
        await transporter.sendMail({
            from: `"BloodBy" <${process.env.SMTP_USER}>`,
            to: gmail,
            subject: "BloodBy Password Recovery OTP",
            text:
                `Your BloodBy password recovery OTP is ${otp}. ` +
                "It expires in 5 minutes. Do not share this code with anyone."
        });

        // Store hashed OTP only after successful email delivery.
        await connection.execute(
            `INSERT INTO password_reset_otp
             (gmail, otp_hash, otp_expires_at, last_sent_at,
              attempts, reset_token_hash, reset_expires_at)
             VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 5 MINUTE),
                     NOW(), 0, NULL, NULL)
             ON DUPLICATE KEY UPDATE
             otp_hash = VALUES(otp_hash),
             otp_expires_at = VALUES(otp_expires_at),
             last_sent_at = NOW(),
             attempts = 0,
             reset_token_hash = NULL,
             reset_expires_at = NULL`,
            [gmail, otpHash]
        );

        return res.status(200).json({
            success: true,
            message: "If this email is registered, an OTP will be sent."
        });

    } catch (error) {
        console.error("Request OTP error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not send OTP. Please try again."
        });

    } finally {
        if (connection) connection.release();
    }
});


// -------------------------------------
// 2. VERIFY OTP
// -------------------------------------

app.post("/api/forgot-password/verify-otp", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();
    const otp = String(req.body.otp || "").trim();

    if (!validGmail(gmail) || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid email and six-digit OTP"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();

        const [rows] = await connection.execute(
            `SELECT otp_hash, otp_expires_at, attempts
             FROM password_reset_otp
             WHERE gmail = ?
             AND otp_expires_at > NOW()`,
            [gmail]
        );

        if (rows.length === 0 || !rows[0].otp_hash) {
            return res.status(400).json({
                success: false,
                message: "OTP is invalid or expired. Request a new OTP."
            });
        }

        if (Number(rows[0].attempts) >= 5) {
            return res.status(429).json({
                success: false,
                message: "Too many attempts. Request a new OTP."
            });
        }

        const submittedHash = hashRecoveryValue(otp);
        const savedHash = String(rows[0].otp_hash);

        const submittedBuffer = Buffer.from(submittedHash, "hex");
        const savedBuffer = Buffer.from(savedHash, "hex");

        const matches =
            submittedBuffer.length === savedBuffer.length &&
            crypto.timingSafeEqual(submittedBuffer, savedBuffer);

        if (!matches) {
            await connection.execute(
                `UPDATE password_reset_otp
                 SET attempts = attempts + 1
                 WHERE gmail = ?`,
                [gmail]
            );

            return res.status(400).json({
                success: false,
                message: "Incorrect OTP"
            });
        }

        // Create a one-time password reset token.
        const resetToken = crypto.randomBytes(32).toString("hex");
        const resetTokenHash = hashRecoveryValue(resetToken);

        const [updateResult] = await connection.execute(
            `UPDATE password_reset_otp
             SET otp_hash = NULL,
                 otp_expires_at = NULL,
                 attempts = 0,
                 reset_token_hash = ?,
                 reset_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE)
             WHERE gmail = ?
             AND otp_expires_at > NOW()`,
            [resetTokenHash, gmail]
        );

        if (updateResult.affectedRows === 0) {
            return res.status(400).json({
                success: false,
                message: "OTP expired. Please request a new OTP."
            });
        }

        return res.status(200).json({
            success: true,
            message: "OTP verified successfully",
            reset_token: resetToken
        });

    } catch (error) {
        console.error("Verify OTP error:", error);

        return res.status(500).json({
            success: false,
            message: "OTP verification failed"
        });

    } finally {
        if (connection) connection.release();
    }
});


// -------------------------------------
// 3. RESET PASSWORD
// -------------------------------------

app.post("/api/forgot-password/reset", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();
    const resetToken = String(req.body.reset_token || "");
    const newPassword = String(req.body.new_password || "");
    const confirmPassword = String(req.body.confirm_password || "");

    if (!validGmail(gmail) || !resetToken) {
        return res.status(400).json({
            success: false,
            message: "Invalid recovery details"
        });
    }

    if (newPassword.length < 6) {
        return res.status(400).json({
            success: false,
            message: "Password must contain at least 6 characters"
        });
    }

    if (newPassword !== confirmPassword) {
        return res.status(400).json({
            success: false,
            message: "Passwords do not match"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT reset_token_hash
             FROM password_reset_otp
             WHERE gmail = ?
             AND reset_expires_at > NOW()
             FOR UPDATE`,
            [gmail]
        );

        if (rows.length === 0 || !rows[0].reset_token_hash) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "Reset session expired. Verify your OTP again."
            });
        }

        const submittedHash = hashRecoveryValue(resetToken);
        const savedHash = String(rows[0].reset_token_hash);

        const submittedBuffer = Buffer.from(submittedHash, "hex");
        const savedBuffer = Buffer.from(savedHash, "hex");

        const matches =
            submittedBuffer.length === savedBuffer.length &&
            crypto.timingSafeEqual(submittedBuffer, savedBuffer);

        if (!matches) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "Invalid reset token"
            });
        }

        const [updateResult] = await connection.execute(
            `UPDATE signup
             SET password = ?, confirm_password = ?
             WHERE LOWER(gmail) = ?`,
            [newPassword, confirmPassword, gmail]
        );

        if (updateResult.affectedRows === 0) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "Account not found"
            });
        }

        // Consume the reset token so it cannot be reused.
        await connection.execute(
            `UPDATE password_reset_otp
             SET reset_token_hash = NULL,
                 reset_expires_at = NULL
             WHERE gmail = ?`,
            [gmail]
        );

        await connection.commit();

        return res.status(200).json({
            success: true,
            message: "Password reset successfully. Please log in."
        });

    } catch (error) {
        if (connection) await connection.rollback();

        console.error("Reset password error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not reset password"
        });

    } finally {
        if (connection) connection.release();
    }
});

// =====================================
// SERVER START
// =====================================

app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");

  console.log("BloodBy Backend Started");
  console.log("--------------------------------");

  console.log(`Server running on port ${PORT}`);
  console.log("Database: Aiven MySQL");
  console.log("Chatbot: Gemini AI");
  console.log("Login API: /api/login");
  console.log("Registration API: POST /api/register");
  console.log("Profile API: /api/profile/:mobile");
  console.log("Update Profile API: PUT /api/profile/:mobile");
  console.log("Donor Status API: PATCH /api/profile/donor-status");
  console.log("Donors API: GET /api/donors");
  console.log("Donor Requests API: /api/donor-requests");
  console.log("Patient Requests API: GET /api/patient-requests/:patientMobile");
  console.log("FCM Token API: POST /api/fcm-token");
  console.log("Logout API: POST /api/logout");
  console.log("Push Notifications:", firebaseReady ? "Enabled" : "Disabled");
  console.log("Chat API: /chat");

  console.log("--------------------------------");
});