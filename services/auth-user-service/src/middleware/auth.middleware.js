import supabase from "../config/supabase.js";
const authenticateUser = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            success: false,
            message: "Invalid Authorization Token"
        });
    }
    const token = authHeader.split(" ")[1];
    try {
        const { data, error } = await supabase.auth.getUser(token);
        if (error || !data.user) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized"
            });
        }
        req.user = data.user;
        req.token=token;
        next();
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Authentication service error"
        });
    }
};
export default authenticateUser;
