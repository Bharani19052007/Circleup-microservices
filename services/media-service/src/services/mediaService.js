import { STORAGE_LIMIT_BYTES } from "../config/storageConfig.js";
import supabase from "../config/supabase.js";
import { randomUUID } from "crypto";
import generateThumbnail from "../utils/thumbnail.js";

const BUCKET_NAME = "circle-up";

export const uploadImage = async (file, groupId, uploadedBy) => {
const storageUsage = await getGroupStorageUsage(groupId);
const thumbnailBuffer = await generateThumbnail(file.buffer);
const thumbnailSize = thumbnailBuffer.length;


const newTotalBytes =
    storageUsage.totalBytes + file.size + thumbnailSize;

if (newTotalBytes > STORAGE_LIMIT_BYTES) {
    throw new Error("Group storage limit exceeded");
}
    const fileName = `${groupId}/${randomUUID()}`;


    const { data: uploadData, error: uploadError } =
        await supabase.storage
            .from(BUCKET_NAME)
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: false
            });

    if (uploadError) {
        throw new Error(uploadError.message);
    }

    let thumbnailPath;

    try {
       thumbnailPath = `${groupId}/thumbnails/${randomUUID()}.webp`;
       const { data: thumbnailData, error: thumbnailError } =
            await supabase.storage
                .from(BUCKET_NAME)
                .upload(thumbnailPath, thumbnailBuffer, {
                    contentType: "image/webp",
                    upsert: false
                });

        if (thumbnailError) {
            throw new Error(thumbnailError.message);
        }

        const { data: mediaData, error: dbError } =
            await supabase
                .from("media")
               .insert({
    group_id: groupId,
    uploaded_by: uploadedBy,
    file_path: uploadData.path,
    thumbnail_path: thumbnailData.path,
    file_name: file.originalname,
    file_size: file.size,
    thumbnail_size: thumbnailSize,
    mime_type: file.mimetype
})
                .select()
                .single();

        if (dbError) {
            throw new Error(dbError.message);
        }

        return mediaData;

    } catch (error) {

        
        const pathsToRemove = [uploadData.path];

        if (thumbnailPath) {
            pathsToRemove.push(thumbnailPath);
        }

        const { error: cleanupError } = await supabase.storage
            .from(BUCKET_NAME)
            .remove(pathsToRemove);

        if (cleanupError) {
            console.error("Storage cleanup failed:", cleanupError.message);
        }

        throw error;
    }
};


export const getGroupMedia = async (groupId) => {

    const { data, error } = await supabase
        .from("media")
        .select("*")
        .eq("group_id", groupId)
        .order("created_at", { ascending: false });

    if (error) {
        throw new Error(error.message);
    }

    const mediaWithUrls = await Promise.all(
        data.map(async (media) => {

            const { data: originalUrl, error: originalError } =
                await supabase.storage
                    .from(BUCKET_NAME)
                    .createSignedUrl(media.file_path, 3600);

            if (originalError) {
                throw new Error(originalError.message);
            }

            const { data: thumbnailUrl, error: thumbnailError } =
                await supabase.storage
                    .from(BUCKET_NAME)
                    .createSignedUrl(media.thumbnail_path, 3600);

            if (thumbnailError) {
                throw new Error(thumbnailError.message);
            }

            return {
                ...media,
                imageUrl: originalUrl.signedUrl,
                thumbnailUrl: thumbnailUrl.signedUrl
            };
        })
    );

    return mediaWithUrls;
};



export const getMediaDownloadUrl = async (mediaId) => {

    const { data: media, error } = await supabase
        .from("media")
        .select("*")
        .eq("id", mediaId)
        .single();

    if (error) {
        throw new Error(error.message);
    }

    const { data: urlData, error: urlError } =
        await supabase.storage
            .from(BUCKET_NAME)
            .createSignedUrl(
                media.file_path,
                3600,
                { download: true }
            );

    if (urlError) {
        throw new Error(urlError.message);
    }

    return {
        mediaId: media.id,
        fileName: media.file_name,
        downloadUrl: urlData.signedUrl
    };
};

export const deleteMedia = async (mediaId) => {

    const { data: media, error: fetchError } = await supabase
        .from("media")
        .select("*")
        .eq("id", mediaId)
        .single();

    if (fetchError) {
        throw new Error(fetchError.message);
    }


    const { error: storageError } = await supabase.storage
        .from(BUCKET_NAME)
        .remove([
            media.file_path,
            ...(media.thumbnail_path ? [media.thumbnail_path] : [])
        ]);

    if (storageError) {
        throw new Error(storageError.message);
    }


    const { error: dbError } = await supabase
        .from("media")
        .delete()
        .eq("id", mediaId);

    if (dbError) {
        throw new Error(dbError.message);
    }

    return {
        mediaId: media.id,
        fileName: media.file_name
    };
};

export const getGroupStorageUsage = async (groupId) => {

    const { data, error } = await supabase
        .from("media")
        .select("file_size, thumbnail_size")
        .eq("group_id", groupId);

    if (error) {
        throw new Error(error.message);
    }

    
    const totalBytes = data.reduce(
        (total, media) =>
            total +
            Number(media.file_size) +
            Number(media.thumbnail_size || 0),
        0
    );

    return {
        groupId,
        totalBytes,
        totalKB: Number((totalBytes / 1024).toFixed(2)),
        totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2))
    };
};

