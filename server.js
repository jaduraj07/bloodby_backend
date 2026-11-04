
import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import db from "./db.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// =====================================
// MIDDLEWARE
// =====================================

app.use(express.json({ limit: "1mb" }));

// =====================================
// GEMINI AI CONFIGURATION
// =====================================

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
});

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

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
            profile: "Available"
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

    // Check required fields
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

    // Validate mobile
    if (!/^\d{10}$/.test(String(mobile).trim())) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid 10-digit mobile number"
        });
    }

    // Validate date format
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob))) {
        return res.status(400).json({
            success: false,
            message: "Date of birth must use YYYY-MM-DD format"
        });
    }

    // Validate password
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

        // Check duplicate mobile and email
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

        // Insert new user into signup table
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

        // Check original user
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

        // Check duplicate mobile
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

                    model: "gemini-3.8-flash",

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

                const isTemporaryError = [
                    429, 500, 502, 503, 504
                ].includes(status);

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
            throw lastError || new Error(
                "No response received from Gemini"
            );
        }

        const reply =
            response.text ||
            "Sorry, I could not generate a response.";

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
    console.log("Login API: /api/login");
    console.log("Registration API: POST /api/register");
    console.log("Profile API: /api/profile/:mobile");
    console.log("Update Profile API: PUT /api/profile/:mobile");
    console.log("Donor Status API: PATCH /api/profile/donor-status");
    console.log("Chat API: /chat");

    console.log("--------------------------------");
});
