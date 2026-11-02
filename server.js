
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

// Retry delay helper
const sleep = (ms) => {
    return new Promise(resolve => setTimeout(resolve, ms));
};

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
            login: "Available"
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

        if (connection) {
            connection.release();
        }
    }
});

// =====================================
// BLOODBY LOGIN API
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

        if (connection) {
            connection.release();
        }
    }
});

// =====================================
// GEMINI AI CHATBOT API
// =====================================

app.post("/chat", async (req, res) => {

    try {

        const { message } = req.body;

        // Validate message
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

        // Maximum 3 attempts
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

                // Stop retrying after success
                break;

            } catch (error) {

                lastError = error;

                const status = Number(error.status);

                const isTemporaryError = [
                    429,
                    500,
                    502,
                    503,
                    504
                ].includes(status);

                console.error(
                    `Gemini attempt ${attempt} failed. Status: ${status}`,
                    error.message
                );

                // Do not retry permanent errors
                if (!isTemporaryError || attempt === 3) {
                    throw error;
                }

                // Wait 1 second, then 2 seconds
                const delay = 1000 * Math.pow(2, attempt - 1);

                console.log(`Retrying Gemini in ${delay} ms`);

                await sleep(delay);
            }
        }

        if (!response) {
            throw lastError || new Error("No response received from Gemini");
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
                error: "The configured AI model is unavailable. Please check the Gemini model configuration."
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
// START SERVER
// =====================================

app.listen(PORT, "0.0.0.0", () => {

    console.log("--------------------------------");
    console.log("BloodBy Backend Started");
    console.log("--------------------------------");

    console.log(`Server running on port ${PORT}`);
    console.log("Database: Aiven MySQL");
    console.log("Chatbot: Gemini AI");
    console.log("Login API: /api/login");
    console.log("Chat API: /chat");

    console.log("--------------------------------");
});
