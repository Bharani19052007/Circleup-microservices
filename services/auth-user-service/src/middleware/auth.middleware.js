import supabase from "../config/supabase.js";

const authenticateUser = async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            success: false,
            message: "Invalid Authorization Token"
        });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
        return res.status(401).json({
            success: false,
            message: "Invalid Authorization Token"
        });
    }

    try {
        const { data, error } = await supabase.auth.getUser(token);

        if (error || !data.user) {
            if (error?.code === "user_banned") {
                return res.status(403).json({
                    success: false,
                    message: "Account is suspended"
                });
            }

            return res.status(401).json({
                success: false,
                message: "Unauthorized"
            });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("id, role, status")
            .eq("id", data.user.id)
            .single();

        if (profileError || !profile) {
            return res.status(403).json({
                success: false,
                message: "User profile not found"
            });
        }

        if (profile.status === "suspended") {
            return res.status(403).json({
                success: false,
                message: "Account is suspended"
            });
        }

        req.user = data.user;
        req.user.role = profile.role;
        req.user.status = profile.status;
        req.token = token;

        next();
    } catch (error) {
        console.error("Authentication Error:", error?.message || "Unexpected error");

        return res.status(500).json({
            success: false,
            message: "Authentication service error"
        });
    }
};

export default authenticateUser;
