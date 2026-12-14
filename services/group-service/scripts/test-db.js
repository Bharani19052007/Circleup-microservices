
import supabase from "../src/config/supabase.js";

async function testDatabase() {
    try {
        const { data, error } = await supabase
            .from("groups")
            .select("id, name")
            .limit(1);

        if (error) {
            throw error;
        }

        console.log("Database connection successful");
        console.log("Result:", data);

    } catch (error) {
        console.error("Database connection failed");
        console.error(error.message);
        process.exitCode = 1;
    }
}

testDatabase();
