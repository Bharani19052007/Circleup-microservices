
import { uploadImage } from "../services/mediaService.js";

export const uploadMedia = async (req, res) => {
    try {
        const file = req.file;
        const { groupId } = req.body;

        // Check whether an image was uploaded
        if (!file) {
            return res.status(400).json({
                success: false,
                message: "Please upload an image"
            });
        }

        // Check whether groupId was provided
        if (!groupId) {
            return res.status(400).json({
                success: false,
                message: "Group ID is required"
            });
        }

        // Upload image using media service
        const result = await uploadImage(file, groupId);

        return res.status(201).json({
            success: true,
            message: "Image uploaded successfully",
            data: result
        });

    } catch (error) {
        console.error("Upload error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Image upload failed"
        });
    }
};
