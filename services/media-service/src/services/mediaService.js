
import supabase from "../config/supabase.js";
import { randomUUID } from "crypto";

const BUCKET_NAME = "circle-up";

export const uploadImage = async (file, groupId) => {

    // Generate a unique filename
    const fileName = `${groupId}/${randomUUID()}`;

    // Upload image to Supabase Storage
    const { data, error } = await supabase.storage
        .from(BUCKET_NAME)
        .upload(fileName, file.buffer, {
            contentType: file.mimetype,
            upsert: false
        });

    if (error) {
    console.log("SUPABASE UPLOAD ERROR:", error);
    throw new Error(error.message);
}

    return {
        path: data.path,
        bucket: BUCKET_NAME,
        originalName: file.originalname,
        size: file.size,
        mimeType: file.mimetype
    };
};
