
import db from "./db.js";

async function testConnection() {
    console.log("Testing BloodBy cloud database connection...");

    try {
        // Test database connection
        const [rows] = await db.query(`
            SELECT
                DATABASE() AS database_name,
                VERSION() AS mysql_version,
                NOW() AS server_time
        `);

        console.log("\n================================");
        console.log("DATABASE CONNECTION SUCCESSFUL!");
        console.log("================================");
        console.log("Database:", rows[0].database_name);
        console.log("MySQL Version:", rows[0].mysql_version);
        console.log("Server Time:", rows[0].server_time);

        // Check BloodBy tables
        const [tables] = await db.query("SHOW TABLES");

        console.log("\nBloodBy Tables:");

        if (tables.length === 0) {
            console.log("No tables found in this database.");
        } else {
            tables.forEach((table) => {
                console.log(Object.values(table)[0]);
            });
        }

    } catch (error) {
        console.error("\n================================");
        console.error("DATABASE CONNECTION FAILED!");
        console.error("================================");
        console.error("Error Code:", error.code || "Unknown");
        console.error("Error Message:", error.message);

    } finally {
        await db.end();
        console.log("\nDatabase connection test finished.");
    }
}

testConnection();
