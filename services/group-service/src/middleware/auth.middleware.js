import supabaseAuth from "../config/supabaseAuth.js";

const debug = process.env.NODE_ENV === "development";

export async function authenticate(req, res, next) {

    // 1. Extract and validate authorization header
    const header = req.headers.authorization;

    const match = typeof header === "string"
        ? /^Bearer[ \t]+([^\s,]+)$/i.exec(header.trim())
        : null;

    if (!match) {
        return res.status(401).json({
            success: false,
            message: "Access token is required"
        });
    }

    // 2. Extract access token
    const token = match[1];

    // 3. Debug token format without exposing token
    if (debug) {
        console.log("Token received:", true);
        console.log("JWT segments:", token.split(".").length);
    }

    try {

        // 4. Verify token using common Supabase Auth
        const { data, error } =
            await supabaseAuth.auth.getUser(token);

        // 5. Debug authentication result
        if (debug) {
            console.log(
                "User verified:",
                !error && Boolean(data?.user?.id)
            );
        }

        // 6. Handle Supabase authentication errors
        if (error) {
            throw error;
        }

        // 7. Extract authenticated user
        const user = data?.user;

        if (!user?.id) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired access token"
            });
        }

        // 8. Get verified email
        const verifiedEmail =
            user.email_confirmed_at && user.email
                ? user.email.trim().toLowerCase()
                : null;

        // 9. Get verified phone number
        let verifiedPhone = null;

        if (user.phone_confirmed_at && user.phone) {

            const phone = user.phone.trim();

            const normalized =
                phone.startsWith("+")
                    ? phone
                    : "+" + phone;

            if (/^\+[1-9]\d{7,14}$/.test(normalized)) {
                verifiedPhone = normalized;
            }
        }

        // 10. Attach authenticated user to request
        req.user = {
            id: user.id,
            email: user.email,
            phone: user.phone || null,
            verifiedEmail,
            verifiedPhone
        };

    } catch (error) {

        // 11. Log safe authentication error details
        const { name, status, code } = error ?? {};

        console.error("Supabase authentication error:", {
            name,
            status,
            code
        });

        // 12. Handle temporary service failures
        if (
            status === 0 ||
            status === 429 ||
            status >= 500 ||
            name === "AuthRetryableFetchError"
        ) {
            return res.status(503).json({
                success: false,
                message: "Authentication service temporarily unavailable"
            });
        }

        // 13. Handle invalid or expired tokens
        if (
            [400, 401, 403].includes(status) ||
            code === "bad_jwt"
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired access token"
            });
        }

        // 14. Handle unexpected errors
        return res.status(500).json({
            success: false,
            message: "Authentication failed"
        });
    }

    // 15. Continue to controller
    return next();
}