
import mysql from "mysql2/promise";
import dotenv from "dotenv";
import fs from "fs";

dotenv.config();

// Use the certificate from Render when available.
// Otherwise, use the local ca.pem file.
const caCertificate = process.env.DB_CA_CERT
    ? Buffer.from(process.env.DB_CA_CERT, "base64").toString("utf8")
    : fs.readFileSync(new URL("./ca.pem", import.meta.url), "utf8");

const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    ssl: {
        ca: caCertificate,
        rejectUnauthorized: true
    },

    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

export default db;
