import {
    uploadImage,
    getGroupMedia,
    getMediaDownloadUrl,
    deleteMedia,
    getGroupStorageUsage
} from "../services/mediaService.js";

export const uploadMedia = async (req, res) => {
    try {
        const file = req.file;
        const { groupId, uploadedBy } = req.body;

        if (!file) {
            return res.status(400).json({
                success: false,
                message: "Please upload an image"
            });
        }


        if (!groupId) {
            return res.status(400).json({
                success: false,
                message: "Group ID is required"
            });
        }

        if (!uploadedBy) {
    return res.status(400).json({
        success: false,
        message: "Uploader ID is required"
    });
     }

        
        const result = await uploadImage(file, groupId, uploadedBy);

        return res.status(201).json({
            success: true,
            message: "Image uploaded successfully",
            data: result
        });

    } catch (error) {
    console.error("Upload error:", error.message);

    if (error.message === "Group storage limit exceeded") {
        return res.status(413).json({
            success: false,
            message: error.message
        });
    }

    return res.status(500).json({
        success: false,
        message: "Unable to upload image"
    });
}
};


export const getGroupMediaController = async (req, res) => {
    try {
        const { groupId } = req.params;

        if (!groupId) {
            return res.status(400).json({
                success: false,
                message: "Group ID is required"
            });
        }

        const media = await getGroupMedia(groupId);

        return res.status(200).json({
            success: true,
            message: "Group media fetched successfully",
            count: media.length,
            data: media
        });

    } catch (error) {
        console.error("Fetch group media error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to fetch group media"
        });
    }
};

export const downloadMediaController = async (req, res) => {
    try {
        const { mediaId } = req.params;

        if (!mediaId) {
            return res.status(400).json({
                success: false,
                message: "Media ID is required"
            });
        }

        const result = await getMediaDownloadUrl(mediaId);

        return res.status(200).json({
            success: true,
            message: "Download URL generated successfully",
            data: result
        });

    } catch (error) {
        console.error("Download error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to generate download URL"
        });
    }
};

export const deleteMediaController = async (req, res) => {
    try {
        const { mediaId } = req.params;

        if (!mediaId) {
            return res.status(400).json({
                success: false,
                message: "Media ID is required"
            });
        }

        const result = await deleteMedia(mediaId);

        return res.status(200).json({
            success: true,
            message: "Image deleted successfully",
            data: result
        });

    } catch (error) {
        console.error("Delete error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to delete image"
        });
    }
};


export const getGroupStorageUsageController = async (req, res) => {
    try {
        const { groupId } = req.params;

        if (!groupId) {
            return res.status(400).json({
                success: false,
                message: "Group ID is required"
            });
        }

        const result = await getGroupStorageUsage(groupId);

        return res.status(200).json({
            success: true,
            message: "Group storage usage fetched successfully",
            data: result
        });

    } catch (error) {
        console.error("Storage usage error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to fetch group storage usage"
        });
    }
};
