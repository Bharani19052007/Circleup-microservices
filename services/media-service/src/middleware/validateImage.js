import { fileTypeFromBuffer } from "file-type";

const validateImage = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Please upload an image"
            });
        }

        const fileType = await fileTypeFromBuffer(req.file.buffer);

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!fileType || !allowedTypes.includes(fileType.mime)) {
            return res.status(400).json({
                success: false,
                message: "Invalid image format"
            });
        }

        next();

    } catch (error) {
        next(error);
    }
};

export default validateImage;