
import supabase from "./supabase.js";

async function testUpload() {
    try {
        console.log("Starting Supabase test...");

        const { data: buckets, error: listError } =
            await supabase.storage.listBuckets();

        if (listError) {
            console.log("Bucket listing error:", listError);
            return;
        }

        console.log(
            "Available buckets:",
            buckets.map(bucket => bucket.name)
        );

        const { data, error } = await supabase.storage
            .from("circle-up")
            .upload(
                "test-folder/test.txt",
                new Blob(["Hello CircleUp"]),
                {
                    contentType: "text/plain",
                    upsert: true
                }
            );

        console.log("Upload data:", data);
        console.log("Upload error:", error);

    } catch (err) {
        console.log("Test failed:", err);
    }
}

testUpload();
