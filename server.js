import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import admin from "firebase-admin";
import db from "./db.js";
import nodemailer from "nodemailer";
import crypto from "node:crypto";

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// =====================================
// GMAIL OTP CONFIGURATION
// =====================================

const OTP_SECRET = process.env.OTP_SECRET;

const mailTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT || 465),
    secure: Number(process.env.SMTP_PORT || 465) === 465,
    auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_APP_PASSWORD
    }
});

// Hash OTP and reset tokens
function hashRecoveryValue(value) {
    if (!OTP_SECRET) {
        throw new Error("OTP_SECRET is not configured");
    }

    return crypto
        .createHmac("sha256", OTP_SECRET)
        .update(String(value))
        .digest("hex");
}

// Safely compare two hashes
function safeHashCompare(first, second) {
    if (!first || !second) return false;

    const a = Buffer.from(first, "hex");
    const b = Buffer.from(second, "hex");

    return a.length === b.length &&
        crypto.timingSafeEqual(a, b);
}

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
// FCM TOKEN REGISTRATION API
// =====================================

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
// DONOR STATUS API (Boolean Support)
// =====================================

app.patch("/api/profile/donor-status", async (req, res) => {
  const mobile = String(req.body.mobile || "").trim();
  const isDonor = req.body.is_donor;

  if (!mobile || (typeof isDonor !== "boolean" && Number(isDonor) !== 0 && Number(isDonor) !== 1)) {
    return res.status(400).json({
      success: false,
      message: "Mobile number and valid donor status are required"
    });
  }

  const numericDonorStatus = typeof isDonor === "boolean" ? (isDonor ? 1 : 0) : Number(isDonor);

  let connection;

  try {
    connection = await db.getConnection();

    const [result] = await connection.execute(
      `UPDATE signup SET is_donor = ?, is_available = ? WHERE mobile = ?`,
      [numericDonorStatus, numericDonorStatus, mobile]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "User account not found"
      });
    }

    return res.status(200).json({
      success: true,
      message: numericDonorStatus === 1 ? "Donor availability enabled" : "Donor availability disabled",
      is_donor: numericDonorStatus
    });
  } catch (error) {
    console.error("Donor status error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update donor status"
    });
  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// DONOR AVAILABILITY API
// =====================================

app.patch("/api/profile/availability", async (req, res) => {
  const mobile = String(req.body.mobile || "").trim();
  const isAvailable = req.body.is_available;

  if (!mobile || typeof isAvailable !== "boolean") {
    return res.status(400).json({
      success: false,
      message: "Mobile number and availability are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [result] = await connection.execute(
      "UPDATE signup SET is_available = ? WHERE mobile = ?",
      [isAvailable ? 1 : 0, mobile]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Availability updated successfully"
    });
  } catch (error) {
    console.error("Availability update error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update availability"
    });
  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// UPDATE DONOR LOCATION API
// =====================================

app.post("/api/profile/location", async (req, res) => {
  const mobile = String(req.body.mobile || "").trim();
  const latitude = Number(req.body.latitude);
  const longitude = Number(req.body.longitude);

  if (
    !mobile ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 || latitude > 90 ||
    longitude < -180 || longitude > 180
  ) {
    return res.status(400).json({
      success: false,
      message: "Valid mobile number, latitude and longitude are required"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [result] = await connection.execute(
      `UPDATE signup
      SET latitude = ?, longitude = ?
      WHERE mobile = ?`,
      [latitude, longitude, mobile]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Location updated successfully"
    });
  } catch (error) {
    console.error("Location update error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update location"
    });
  } finally {
    if (connection) connection.release();
  }
});

// =====================================
// GET DONORS API
// =====================================

app.get("/api/donors", async (req, res) => {
  const bloodGroup = String(req.query.blood_group || "").trim();
  const currentMobile = String(req.query.mobile || "").trim();

  let connection;

  try {
    connection = await db.getConnection();

    let sql = `
      SELECT username, mobile, blood_group, state, district,
      pincode, is_online, is_available, latitude, longitude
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

    if (currentMobile) {
      sql += " AND mobile <> ?";
      params.push(currentMobile);
    }

    sql += " ORDER BY is_online DESC, is_available DESC, username ASC";

    const [donors] = await connection.execute(sql, params);

    return res.status(200).json({
      success: true,
      message: "Donors loaded successfully",
      donors
    });
  } catch (error) {
    console.error("Get donors error:", error);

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
    req.body.patient_mobile || req.body.patientMobile || ""
  ).trim();

  const donorMobile = String(
    req.body.donor_mobile || req.body.donorMobile || ""
  ).trim();

  const patientName = String(req.body.patient_name || "").trim();
  const patientBloodGroup = String(req.body.patient_blood_group || "").trim();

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

    const patient = patients[0];
    const finalPatientName = patientName || patient.username;
    const finalPatientBlood = patientBloodGroup || patient.blood_group || "";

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

    const [existing] = await connection.execute(
      `SELECT request_id
      FROM donor_request
      WHERE patient_mobile = ?
      AND donor_mobile = ?
      AND status IN ('PENDING', 'pending', 'accepted', 'ACCEPTED')`,
      [patientMobile, donorMobile]
    );

    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        message: "A request already exists for this donor"
      });
    }

    const [insertResult] = await connection.execute(
      `INSERT INTO donor_request
      (patient_mobile, donor_mobile, patient_name,
      patient_blood_group, status, created_at)
      VALUES (?, ?, ?, ?, 'PENDING', NOW())`,
      [
        patientMobile,
        donorMobile,
        finalPatientName,
        finalPatientBlood
      ]
    );

    // Notify the donor about the new request.
    await sendPushNotification(
      donorMobile,
      "New blood donation request",
      `${finalPatientName} has sent you a blood donation request.`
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
  const donorMobile = String(req.params.donorMobile).trim();

  let connection;

  try {
    connection = await db.getConnection();

    const [requests] = await connection.execute(
      `SELECT request_id, patient_mobile, donor_mobile,
      patient_name, patient_blood_group,
      status, created_at, meeting_latitude, meeting_longitude,
      meeting_address
      FROM donor_request
      WHERE donor_mobile = ?
      ORDER BY created_at DESC`,
      [donorMobile]
    );

    return res.status(200).json({
      success: true,
      requests: requests
    });

  } catch (error) {
    console.error("Get donor requests API error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load donor requests"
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
  const donorMobile = String(req.body.donor_mobile || "").trim();
  const status = String(req.body.status || "").trim().toUpperCase();

  if (!Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Invalid request ID"
    });
  }

  if (!["ACCEPTED", "REJECTED"].includes(status)) {
    return res.status(400).json({
      success: false,
      message: "Status must be accepted or rejected"
    });
  }

  let connection;

  try {
    connection = await db.getConnection();

    const [requests] = await connection.execute(
      `SELECT patient_mobile, donor_mobile, patient_name
      FROM donor_request
      WHERE request_id = ?`,
      [requestId]
    );

    if (requests.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Request not found"
      });
    }

    const request = requests[0];

    const [result] = await connection.execute(
      `UPDATE donor_request
      SET status = ?
      WHERE request_id = ?`,
      [status, requestId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Could not update request status"
      });
    }

    // Notify the patient about the donor's decision.
    await sendPushNotification(
      request.patient_mobile,
      status === "ACCEPTED" ? "Donation Request Accepted" : "Donation Request Rejected",
      status === "ACCEPTED"
        ? "The donor has accepted your blood donation request."
        : "The donor has rejected your blood donation request."
    );

    return res.status(200).json({
      success: true,
      message: `Request ${status.toLowerCase()} successfully`
    });

  } catch (error) {
    console.error("Update request status error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not update request status"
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
    const { message } = req.body;

    if (
      !message ||
      typeof message !== "string" ||
      !message.trim()
    ) {
      return res.status(400).json({
        success: false,
        error: "Message is required"
      });
    }

    let response;
    let lastError;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        console.log(`Gemini attempt ${attempt}/3`);

        response = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: message.trim(),
          config: {
            systemInstruction:
              "You are BloodBy AI, a helpful blood donation assistant. " +
              "Provide clear and simple information about blood donation, " +
              "blood groups, donor eligibility, and blood donation awareness. " +
              "Do not diagnose diseases or replace medical professionals. " +
              "Never guarantee that someone is eligible to donate blood. " +
              "Donor eligibility must always be confirmed by qualified medical staff. " +
              "For emergencies, advise users to contact emergency services " +
              "or qualified medical professionals."
          }
        });

        console.log("Gemini response received successfully.");
        break;

      } catch (error) {
        lastError = error;

        const status = Number(error.status);
        const isTemporaryError = [429, 500, 502, 503, 504].includes(status);

        console.error(
          `Gemini attempt ${attempt} failed. Status: ${status}`,
          error.message
        );

        if (!isTemporaryError || attempt === 3) {
          throw error;
        }

        const delay = 1000 * Math.pow(2, attempt - 1);
        console.log(`Retrying Gemini in ${delay} ms`);
        await sleep(delay);
      }
    }

    if (!response) {
      throw lastError || new Error("No response received from Gemini");
    }

    const reply = response.text || "Sorry, I could not generate a response.";

    return res.status(200).json({
      success: true,
      reply: reply,
      response: reply,
      output_text: reply
    });

  } catch (error) {
    console.error("Gemini API error:", error);

    const status = Number(error.status);

    if (status === 404) {
      return res.status(503).json({
        success: false,
        error: "The configured AI model is unavailable. Check the Gemini model configuration."
      });
    }

    if (status === 429 || status === 503) {
      return res.status(503).json({
        success: false,
        error: "The AI service is busy. Please try again shortly."
      });
    }

    return res.status(500).json({
      success: false,
      error: "Chatbot service is temporarily unavailable. Please try again."
    });
  }
});

// =====================================
// GMAIL OTP PASSWORD RECOVERY
// =====================================

// =====================================
// 1. REQUEST GMAIL OTP
// =====================================

app.post("/api/forgot-password/request-otp", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();

    if (!gmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gmail)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid Gmail address"
        });
    }

    if (!OTP_SECRET || !process.env.SMTP_USER ||
        !process.env.SMTP_APP_PASSWORD) {
        console.error("OTP environment configuration is incomplete.");

        return res.status(500).json({
            success: false,
            message: "Email service is not configured"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();

        // Check whether this Gmail is registered
        const [users] = await connection.execute(
            `SELECT gmail FROM signup WHERE LOWER(gmail) = ?`,
            [gmail]
        );

        // Generic response to avoid revealing registered accounts
        if (users.length === 0) {
            return res.status(200).json({
                success: true,
                message: "If this email is registered, an OTP will be sent."
            });
        }

        // Check resend cooldown
        const [existing] = await connection.execute(
            `SELECT last_sent_at
             FROM password_reset_otp
             WHERE gmail = ?`,
            [gmail]
        );

        if (existing.length > 0 && existing[0].last_sent_at) {
            const elapsed =
                Date.now() - new Date(existing[0].last_sent_at).getTime();

            if (elapsed < 60000) {
                const remaining = Math.ceil((60000 - elapsed) / 1000);

                return res.status(429).json({
                    success: false,
                    message: `Please wait ${remaining} seconds before requesting another OTP.`
                });
            }
        }

        // Generate a cryptographically secure six-digit OTP
        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = hashRecoveryValue(otp);

        // OTP valid for five minutes
        const expiry = new Date(Date.now() + 5 * 60 * 1000);

        await connection.execute(
            `INSERT INTO password_reset_otp
             (gmail, otp_hash, otp_expires_at, last_sent_at,
              attempts, reset_token_hash, reset_expires_at)
             VALUES (?, ?, ?, NOW(), 0, NULL, NULL)
             ON DUPLICATE KEY UPDATE
             otp_hash = VALUES(otp_hash),
             otp_expires_at = VALUES(otp_expires_at),
             last_sent_at = NOW(),
             attempts = 0,
             reset_token_hash = NULL,
             reset_expires_at = NULL`,
            [gmail, otpHash, expiry]
        );

        // Send OTP to the registered Gmail address
        try {
            await mailTransporter.sendMail({
                from: `"BloodBy" <${process.env.SMTP_USER}>`,
                to: gmail,
                subject: "BloodBy - Password Reset OTP",
                text:
                    `Your BloodBy password reset OTP is ${otp}.\n\n` +
                    `This OTP is valid for 5 minutes.\n` +
                    `Do not share this OTP with anyone.`,
                html: `
                    <div style="font-family:Arial,sans-serif;padding:20px">
                        <h2>BloodBy Password Recovery</h2>
                        <p>Your password reset OTP is:</p>
                        <h1 style="letter-spacing:6px">${otp}</h1>
                        <p>This OTP is valid for <b>5 minutes</b>.</p>
                        <p>Do not share this OTP with anyone.</p>
                        <p>Thank you,<br>BloodBy Team</p>
                    </div>
                `
            });
        } catch (mailError) {
            console.error("OTP email sending failed:", mailError.message);

            await connection.execute(
                `UPDATE password_reset_otp
                 SET otp_hash = NULL,
                     otp_expires_at = NULL,
                     last_sent_at = NULL
                 WHERE gmail = ?`,
                [gmail]
            );

            return res.status(500).json({
                success: false,
                message: "Could not send OTP email. Please try again."
            });
        }

        return res.status(200).json({
            success: true,
            message: "OTP sent successfully to your registered Gmail."
        });

    } catch (error) {
        console.error("Request OTP API error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not process OTP request"
        });

    } finally {
        if (connection) connection.release();
    }
});


// =====================================
// 2. VERIFY GMAIL OTP
// =====================================

app.post("/api/forgot-password/verify-otp", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();
    const otp = String(req.body.otp || "").trim();

    if (!gmail || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
            success: false,
            message: "Valid Gmail and six-digit OTP are required"
        });
    }

    let connection;

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT otp_hash, otp_expires_at, attempts
             FROM password_reset_otp
             WHERE gmail = ?
             FOR UPDATE`,
            [gmail]
        );

        if (rows.length === 0 || !rows[0].otp_hash) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "OTP not found. Please request a new OTP."
            });
        }

        const record = rows[0];

        if (new Date(record.otp_expires_at).getTime() < Date.now()) {
            await connection.execute(
                `UPDATE password_reset_otp
                 SET otp_hash = NULL,
                     otp_expires_at = NULL
                 WHERE gmail = ?`,
                [gmail]
            );

            await connection.commit();

            return res.status(400).json({
                success: false,
                message: "OTP expired. Please request a new OTP."
            });
        }

        if (Number(record.attempts) >= 5) {
            await connection.execute(
                `UPDATE password_reset_otp
                 SET otp_hash = NULL,
                     otp_expires_at = NULL
                 WHERE gmail = ?`,
                [gmail]
            );

            await connection.commit();

            return res.status(429).json({
                success: false,
                message: "Too many incorrect attempts. Request a new OTP."
            });
        }

        const enteredHash = hashRecoveryValue(otp);

        if (!safeHashCompare(record.otp_hash, enteredHash)) {
            await connection.execute(
                `UPDATE password_reset_otp
                 SET attempts = attempts + 1
                 WHERE gmail = ?`,
                [gmail]
            );

            await connection.commit();

            return res.status(400).json({
                success: false,
                message: "Incorrect OTP. Please try again."
            });
        }

        // Generate a secure password-reset token
        const resetToken = crypto.randomBytes(32).toString("hex");
        const resetTokenHash = hashRecoveryValue(resetToken);

        // Reset token valid for ten minutes
        const resetExpiry = new Date(Date.now() + 10 * 60 * 1000);

        await connection.execute(
            `UPDATE password_reset_otp
             SET otp_hash = NULL,
                 otp_expires_at = NULL,
                 reset_token_hash = ?,
                 reset_expires_at = ?
             WHERE gmail = ?`,
            [resetTokenHash, resetExpiry, gmail]
        );

        await connection.commit();

        return res.status(200).json({
            success: true,
            message: "OTP verified successfully",
            reset_token: resetToken
        });

    } catch (error) {
        if (connection) await connection.rollback();

        console.error("Verify OTP API error:", error);

        return res.status(500).json({
            success: false,
            message: "OTP verification failed"
        });

    } finally {
        if (connection) connection.release();
    }
});


// =====================================
// 3. RESET PASSWORD
// =====================================

app.post("/api/forgot-password/reset", async (req, res) => {
    const gmail = String(req.body.gmail || "").trim().toLowerCase();
    const resetToken = String(req.body.reset_token || "").trim();
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirm_password || "");

    if (!gmail || !resetToken || !password || !confirmPassword) {
        return res.status(400).json({
            success: false,
            message: "All fields are required"
        });
    }

    if (password.length < 6) {
        return res.status(400).json({
            success: false,
            message: "Password must contain at least 6 characters"
        });
    }

    if (password !== confirmPassword) {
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
            `SELECT reset_token_hash, reset_expires_at
             FROM password_reset_otp
             WHERE gmail = ?
             FOR UPDATE`,
            [gmail]
        );

        if (rows.length === 0 || !rows[0].reset_token_hash) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "Invalid or expired reset session. Verify your OTP again."
            });
        }

        const record = rows[0];

        if (new Date(record.reset_expires_at).getTime() < Date.now()) {
            await connection.execute(
                `DELETE FROM password_reset_otp WHERE gmail = ?`,
                [gmail]
            );

            await connection.commit();

            return res.status(400).json({
                success: false,
                message: "Reset session expired. Please request a new OTP."
            });
        }

        const enteredTokenHash = hashRecoveryValue(resetToken);

        if (!safeHashCompare(
            record.reset_token_hash,
            enteredTokenHash
        )) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "Invalid password reset token"
            });
        }

        const [users] = await connection.execute(
            `SELECT mobile FROM signup WHERE LOWER(gmail) = ?`,
            [gmail]
        );

        if (users.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "User account not found"
            });
        }

        // Keep compatibility with your existing login API.
        // Your current login compares the stored password directly.
        await connection.execute(
            `UPDATE signup
             SET password = ?, confirm_password = ?
             WHERE LOWER(gmail) = ?`,
            [password, confirmPassword, gmail]
        );

        // Make reset token unusable after successful password change
        await connection.execute(
            `DELETE FROM password_reset_otp WHERE gmail = ?`,
            [gmail]
        );

        await connection.commit();

        return res.status(200).json({
            success: true,
            message: "Password reset successfully. Please log in."
        });

    } catch (error) {
        if (connection) await connection.rollback();

        console.error("Reset password API error:", error);

        return res.status(500).json({
            success: false,
            message: "Could not reset password"
        });

    } finally {
        if (connection) connection.release();
    }
});


// =====================================
// UNKNOWN API ROUTE HANDLER
// =====================================

app.use((req, res) => {
  return res.status(404).json({
    success: false,
    message: "API route not found",
    path: req.originalUrl
  });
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
  console.log("Login API: POST /api/login");
  console.log("Registration API: POST /api/register");
  console.log("Profile API: GET/PUT /api/profile/:mobile");
  console.log("Donor Status API: PATCH /api/profile/donor-status");
  console.log("Donors API: GET /api/donors");
  console.log("Donor Requests API: POST /api/donor-requests");
  console.log("Patient Requests API: GET /api/patient-requests/:patientMobile");
  console.log("FCM Token API: POST /api/fcm-token");
  console.log("Push Notifications:", firebaseReady ? "Enabled" : "Disabled");
  console.log("Chat API: POST /chat");
  console.log("--------------------------------");
});