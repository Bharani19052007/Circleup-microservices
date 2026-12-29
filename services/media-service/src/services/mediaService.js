import { STORAGE_LIMIT_BYTES } from "../config/storageConfig.js";
import supabase from "../config/supabase.js";
import { randomUUID } from "crypto";
import generateThumbnail from "../utils/thumbnail.js";
import { AppError } from "../utils/grpcUtils.js";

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

            // Generate original image URL
            const { data: originalUrl, error: originalError } =
                await supabase.storage
                    .from(BUCKET_NAME)
                    .createSignedUrl(media.file_path, 3600);

            if (originalError) {
                throw new Error(originalError.message);
            }

            // Generate thumbnail URL only if thumbnail exists
            let thumbnailSignedUrl = null;

            if (media.thumbnail_path) {

                const { data: thumbnailUrl, error: thumbnailError } =
                    await supabase.storage
                        .from(BUCKET_NAME)
                        .createSignedUrl(media.thumbnail_path, 3600);

                if (thumbnailError) {
                    throw new Error(thumbnailError.message);
                }

                thumbnailSignedUrl = thumbnailUrl.signedUrl;
            }

            return {
                ...media,
                imageUrl: originalUrl.signedUrl,
                thumbnailUrl: thumbnailSignedUrl
            };
        })
    );

    return mediaWithUrls;
};



export const getMediaById = async (mediaId) => {
    const { data, error } = await supabase
        .from("media")
        .select("id, group_id, uploaded_by, file_path, thumbnail_path, file_name, file_size, thumbnail_size, mime_type, created_at")
        .eq("id", mediaId)
        .maybeSingle();

    if (error) {
        throw new Error(error.message);
    }

    return data;
};

export const getMediaDownloadUrl = async (mediaId, existingMedia = null) => {
    const media = existingMedia ?? await getMediaById(mediaId);

    if (!media) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Media not found");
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

export const deleteMedia = async (mediaId, existingMedia = null) => {
    const media = existingMedia ?? await getMediaById(mediaId);

    if (!media) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Media not found");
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
        .eq("id", media.id)
        .eq("group_id", media.group_id);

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


export const getGroupMediaCount = async (groupId) => {

    const { count, error } = await supabase
        .from("media")
        .select("*", { count: "exact", head: true })
        .eq("group_id", groupId);

   if (error) {
    console.error("Supabase Count Query Error:", {
    name: error.name,
    message: error.message,
    code: error.code,
    details: error.details,
    hint: error.hint,
    status: error.status,
    stack: error.stack
});
}

    return count ?? 0;
};


export const getMemberStorageUsage = async (groupId, userId) => {

    const { data, error } = await supabase
        .from("media")
        .select("file_size, thumbnail_size")
        .eq("group_id", groupId)
        .eq("uploaded_by", userId);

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
        userId,
        totalBytes
    };
};


export const deleteGroupMedia = async (groupId) => {

    // 1. Fetch all media records belonging to the group
    const { data: mediaList, error: fetchError } = await supabase
        .from("media")
        .select("id, file_path, thumbnail_path")
        .eq("group_id", groupId);

    if (fetchError) {
        throw new Error(fetchError.message);
    }

    // No media available for this group
    if (mediaList.length === 0) {
        return {
            success: true,
            deletedCount: 0
        };
    }

    // 2. Collect original image and thumbnail paths
    const pathsToRemove = mediaList.flatMap((media) => [
        media.file_path,
        ...(media.thumbnail_path ? [media.thumbnail_path] : [])
    ]);

    // 3. Delete images from Supabase Storage
    const { error: storageError } = await supabase.storage
        .from(BUCKET_NAME)
        .remove(pathsToRemove);

    if (storageError) {
        throw new Error(storageError.message);
    }

    // 4. Delete media records from database
    const { error: dbError } = await supabase
        .from("media")
        .delete()
        .eq("group_id", groupId);

    if (dbError) {
        throw new Error(dbError.message);
    }

    return {
        success: true,
        deletedCount: mediaList.length
    };
};

export const getGroupProfileMedia = async (groupId) => {
    const { data, error } = await supabase
        .from("group_profile_media")
        .select("media_id")
        .eq("group_id", groupId)
        .single();

    if (error) {
        if (error.code === "PGRST116") {
            return null;
        }

        throw new Error(error.message);
    }

    if (!data.media_id) {
        return null;
    }

    const { data: media, error: mediaError } = await supabase
        .from("media")
        .select("id, file_path")
        .eq("id", data.media_id)
        .single();

    if (mediaError) {
        throw new Error(mediaError.message);
    }

    const { data: signedUrl, error: urlError } = await supabase.storage
        .from(BUCKET_NAME)
        .createSignedUrl(media.file_path, 3600);

    if (urlError) {
        throw new Error(urlError.message);
    }

    return {
        mediaId: media.id,
        fileUrl: signedUrl.signedUrl
    };
};

export const updateGroupProfileMedia = async (groupId, mediaId) => {
    // Check whether the media belongs to this group
    const { data: media, error: mediaError } = await supabase
        .from("media")
        .select("id")
        .eq("id", mediaId)
        .eq("group_id", groupId)
        .single();

    if (mediaError || !media) {
        throw new Error("Media not found in this group");
    }

    // Insert or update the group's profile media
    const { error } = await supabase
        .from("group_profile_media")
        .upsert(
            {
                group_id: groupId,
                media_id: mediaId,
                updated_at: new Date().toISOString()
            },
            { onConflict: "group_id" }
        );

    if (error) {
        throw new Error(error.message);
    }

    return {
        success: true,
        message: "Group profile media updated successfully"
    };
};

export const deleteGroupProfileMedia = async (groupId) => {
    const { data, error } = await supabase
        .from("group_profile_media")
        .delete()
        .eq("group_id", groupId)
        .select("group_id");

    if (error) {
        throw new Error(error.message);
    }

    return {
        success: true,
        message: data.length > 0
            ? "Group profile media deleted successfully"
            : "No profile media found for this group"
    };
};