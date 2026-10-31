
import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import db from "./db.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// ===============================
// MIDDLEWARE
// ===============================

app.use(express.json());

// ===============================
// GEMINI AI CONFIGURATION
// ===============================

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
});

// ===============================
// HOME API
// ===============================

app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "BloodBy Backend is running!",
        services: {
            database: "Aiven MySQL",
            chatbot: "Gemini AI",
            login: "Available"
        }
    });
});

// ===============================
// DATABASE TEST API
// ===============================

app.get("/api/db-test", async (req, res) => {
    let connection;

    try {
        connection = await db.getConnection();

        const [rows] = await connection.execute(
            "SELECT DATABASE() AS database_name, VERSION() AS mysql_version"
        );

        res.json({
            success: true,
            message: "Database connected successfully",
            database: rows[0].database_name,
            mysqlVersion: rows[0].mysql_version
        });

    } catch (error) {
        console.error("Database test error:", error);

        res.status(500).json({
            success: false,
            message: "Database connection failed"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// ===============================
// BLOODBY LOGIN API
// ===============================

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

        // Check user credentials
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

        // Update user's online status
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
        if (connection) {
            connection.release();
        }
    }
});

// ===============================
// GEMINI AI CHATBOT API
// ===============================

app.post("/chat", async (req, res) => {

    try {
        const { message } = req.body;

        if (!message) {
            return res.status(400).json({
                error: "Message is required"
            });
        }

        const response = await ai.models.generateContent({
            model: "gemini-flash-latest",

            contents: message,

            config: {
                systemInstruction:
                    "You are BloodBy AI, a helpful blood donation assistant. " +
                    "Provide clear information about blood donation, blood groups, " +
                    "donor eligibility, and general blood donation awareness. " +
                    "Do not diagnose diseases or replace medical professionals. " +
                    "For emergencies, advise users to contact emergency services " +
                    "or qualified medical professionals. Donor eligibility must " +
                    "always be confirmed by qualified medical staff."
            }
        });

        const reply = response.text || "Sorry, I could not generate a response.";

        res.json({
            success: true,
            reply: reply,
            response: reply,
            output_text: reply
        });

    } catch (error) {
        console.error("Gemini API error:", error);

        res.status(500).json({
            success: false,
            error: "Chatbot service is temporarily unavailable"
        });
    }
});

// ===============================
// START SERVER
// ===============================

app.listen(PORT, "0.0.0.0", () => {

    console.log("--------------------------------");
    console.log("BloodBy Backend Started");
    console.log("--------------------------------");

    console.log(`Server running on port ${PORT}`);
    console.log("Database: Aiven MySQL");
    console.log("Chatbot: Gemini AI");
    console.log("Login API: /api/login");

    console.log("--------------------------------");
});
