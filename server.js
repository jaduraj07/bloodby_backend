import express from "express";
import dotenv from "dotenv";
import db from "./db.js";
import { FAQS } from "./bloodby_dataset.js";
import bcrypt from "bcryptjs";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "1mb" }));

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function calculateAgeFromDob(dob) {
    if (!dob) return null;

    const raw = dob instanceof Date
        ? dob.toISOString().slice(0, 10)
        : String(dob).trim().slice(0, 10);

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    const birthDate = new Date(Date.UTC(year, month - 1, day));
    if (
        birthDate.getUTCFullYear() !== year ||
        birthDate.getUTCMonth() !== month - 1 ||
        birthDate.getUTCDate() !== day
    ) {
        return null;
    }

    const now = new Date();
    let age = now.getUTCFullYear() - year;
    const monthDiff = now.getUTCMonth() - (month - 1);
    const dayDiff = now.getUTCDate() - day;

    if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
        age -= 1;
    }

    return age >= 0 ? age : null;
}

async function createNotification(
    connection,
    mobile,
    title,
    message,
    type,
    referenceId = null
) {
    const recipient = String(mobile || "").trim();

    if (!recipient) {
        throw new Error("Notification recipient is required");
    }

    await connection.execute(
        `INSERT INTO notifications
        (user_mobile, title, message, type, reference_id)
        VALUES (?, ?, ?, ?, ?)`,
        [
            recipient,
            String(title),
            String(message),
            String(type),
            referenceId
        ]
    );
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
        const privateKey = process.env.FIREBASE_PRIVATE_KEY
            .replace(/^"|"$/g, "")
            .replace(/\\n/g, "\n")
            .trim();

        console.log("Firebase project ID present:", !!process.env.FIREBASE_PROJECT_ID);
        console.log("Firebase client email present:", !!process.env.FIREBASE_CLIENT_EMAIL);
        console.log("Private key starts correctly:", privateKey.startsWith("-----BEGIN PRIVATE KEY-----"));
        console.log("Private key ends correctly:", privateKey.endsWith("-----END PRIVATE KEY-----"));

        if (getApps().length === 0) {
            initializeApp({
                credential: cert({
                    projectId: process.env.FIREBASE_PROJECT_ID.trim(),
                    clientEmail: process.env.FIREBASE_CLIENT_EMAIL.trim(),
                    privateKey: privateKey
                })
            });
        }

        firebaseReady = true;
        console.log("Firebase Admin initialized successfully.");

    } catch (error) {
        console.error("Firebase Admin initialization failed:", error);
    }
} else {
    console.error("Firebase Admin initialization failed: Missing environment variables.");
}

async function sendPushNotification(mobile, title, body) {
    if (!firebaseReady) {
        console.error("FCM ERROR: Firebase Admin is not initialized.");
        return false;
    }

    let connection;

    try {
        connection = await db.getConnection();

        const [rows] = await connection.execute(
            "SELECT fcm_token FROM user_fcm_tokens WHERE mobile = ?",
            [String(mobile).trim()]
        );

        if (rows.length === 0 || !rows[0].fcm_token) {
            console.error("FCM ERROR: No token found for recipient:", mobile);
            return false;
        }

        const token = rows[0].fcm_token;

        console.log("FCM: Sending notification to recipient:", mobile);

        const message = {
            token: token,
            notification: {
                title: String(title),
                body: String(body)
            },
            android: {
                priority: "high",
                notification: {
                    channelId: "bloodby_notifications",
                    sound: "default"
                }
            },
            data: {
                title: String(title),
                body: String(body)
            }
        };

        const response = await getMessaging().send(message);
        console.log("FCM SUCCESS: Message ID:", response);
        return true;

    } catch (error) {
        console.error("FCM SEND ERROR:", error.code, error.message);
        return false;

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
      chatbot: "Dataset / Local FAQ Engine",
      login: "Available",
      registration: "Available",
      profile: "Available",
      donors: "Available",
      donorRequests: "Available",
      adminLogin: "Available",
      notifications: "Database polling enabled"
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
            SELECT
                username,
                mobile,
                dob,
                blood_group,
                latitude,
                longitude,
                is_online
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

        const enrichedDonors = donors.map((donor) => {
            const ageYears = calculateAgeFromDob(donor.dob);
            return {
                ...donor,
                age_years: ageYears,
                age_label: ageYears !== null ? `${ageYears} yrs` : "Not provided"
            };
        });

        return res.status(200).json({
            success: true,
            message: "Donors loaded successfully",
            donors: enrichedDonors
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
    await createNotification(
    connection,
    donorMobile,
    "New blood donation request",
    `${patient.username} has sent you a blood donation request.`,
    "BLOOD_REQUEST",
    insertResult.insertId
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
    await createNotification(
    connection,
    patientMobile,
    status === "ACCEPTED"
        ? "Donation request accepted"
        : "Donation request rejected",
    status === "ACCEPTED"
        ? "The donor has accepted your blood donation request."
        : "The donor has rejected your blood donation request.",
    status === "ACCEPTED"
        ? "REQUEST_ACCEPTED"
        : "REQUEST_REJECTED",
    requestId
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
// CHATBOT API (DATASET DRIVEN)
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

    let bestMatch = null;
    let highestScore = 0;

    for (const faq of FAQS) {
      let score = 0;
      const normalizedQuestion = faq.question.toLowerCase();

      if (normalizedMessage === normalizedQuestion) {
        score += 10;
      }

      for (const keyword of faq.keywords) {
        const normalizedKeyword = keyword.toLowerCase();

        if (normalizedMessage.includes(normalizedKeyword)) {
          score += normalizedKeyword.includes(" ")
            ? normalizedKeyword.split(" ").length * 3
            : 2;
        }
      }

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

    if (bestMatch && highestScore >= 3) {
      const reply = bestMatch.answer;

      return res.status(200).json({
        success: true,
        reply,
        response: reply,
        output_text: reply,
        category: bestMatch.category
      });
    }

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

app.listen(PORT, () => {
  console.log(`BloodBy Backend listening on port ${PORT}`);
});