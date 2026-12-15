
import multer from "multer";

// Store uploaded files temporarily in server memory
const storage = multer.memoryStorage();

// Configure Multer
const upload = multer({
    storage: storage,

    limits: {
        fileSize: 10 * 1024 * 1024
    },

    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith("image/")) {
            cb(null, true);
        } else {
            cb(new Error("Only image files are allowed!"), false);
        }
    }
});

export default upload;
