import express from 'express'
import cors from 'cors'
import helmet from 'helmet'

import healthRoutes from './routes/health.routes.js'
import locationRoutes from './routes/location.routes.js'
import errorHandler from './middleware/error.middleware.js'
import pinRoutes from './routes/pin.routes.js'
import requestId from './middleware/requestId.js'
import { createRateLimiter } from './middleware/rateLimit.js'

const parseAllowedOrigins = (env = process.env) => {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || '').trim()
    if (raw) {
        return raw.split(',').map((item) => item.trim()).filter(Boolean)
    }

    const isProd = (env.NODE_ENV || '').trim().toLowerCase() === 'production'
    return isProd ? [] : ['http://localhost:5173']
}

/**
 * Create Location Service Express app with fail-closed CORS, rate limiting, and sanitized error handling.
 */
export function createApp(deps = {}) {
    const app = express()
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins()
    const locationRateLimit = deps.rateLimit ?? createRateLimiter({
        windowMs: 60 * 1000,
        max: Number(process.env.LOCATION_RATE_LIMIT_MAX || 120),
        message: 'Too many location requests, please try again later'
    })

    app.use(helmet())
    app.use(requestId)
    app.use(cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin)) {
                return callback(null, true)
            }
            return callback(null, false)
        }
    }))
    app.use(express.json({ limit: '16kb' }))

    app.get('/', (req, res) => {
        res.send('Location Service is running')
    })

    app.use('/', healthRoutes)
    app.use('/location', locationRateLimit, deps.locationRoutes ?? locationRoutes)
    app.use('/location', locationRateLimit, deps.pinRoutes ?? pinRoutes)

    app.use(errorHandler)

    return app
}

const app = createApp()

export default app
