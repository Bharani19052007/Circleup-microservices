import app from "./app.js";

const PORT = Number(process.env.PORT || 3002);

const server = app.listen(PORT, () => {
    console.log("==============================");
    console.log("CircleUp Group Microservice");
    console.log(`Server running on port ${PORT}`);
    console.log(`http://localhost:${PORT}`);
    console.log("==============================");
});

server.on("error", (error) => {
    console.error("Server error:", error.message);
    process.exit(1);
});