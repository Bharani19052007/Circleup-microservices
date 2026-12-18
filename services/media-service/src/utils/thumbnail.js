
import sharp from "sharp";

const generateThumbnail = async (imageBuffer) => {
    return await sharp(imageBuffer)
        .resize({
            width: 300,
            height: 300,
            fit: "inside",
            withoutEnlargement: true
        })
        .webp({ quality: 70 })
        .toBuffer();
};

export default generateThumbnail;
