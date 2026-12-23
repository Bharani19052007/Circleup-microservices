import supabase from '../config/supabase.js'

export const authenticateUser = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({
                message: 'Access token is required'
            })
        }

        const token = authHeader.split(' ')[1]

        if (!token) {
            return res.status(401).json({
                message: 'Access token is required'
            })
        }

        const { data, error } = await supabase.auth.getUser(token)

        if (error) {
            console.error('Auth error:', error.message)
            console.error('Error code:', error.code)
        }

        if (error || !data?.user) {
            return res.status(401).json({
                message: 'Invalid or expired access token'
            })
        }

        // Store the verified user
        req.user = data.user

        // Store the verified access token for internal gRPC calls
        req.token = token

        next()

    } catch (error) {
        next(error)
    }
}