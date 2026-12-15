import "dotenv/config";
import app from "./app.js";

const PORT = process.env.PORT || 5004;

app.listen(PORT, () => {
    console.log(`Media Service running on port ${PORT}`);
}); 