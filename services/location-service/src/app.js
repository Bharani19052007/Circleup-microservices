import express from 'express'
import cors from 'cors'
import helmet from 'helmet'

import healthRoutes from './routes/health.routes.js'
import locationRoutes from './routes/location.routes.js'
import errorHandler from './middleware/error.middleware.js'
import pinRoutes from "./routes/pin.routes.js"

const app = express()

// Global middleware
app.use(helmet())
app.use(cors())
app.use(express.json())

// Welcome endpoint
app.get('/', (req, res) => {
    res.send('Location Service is running')
})

// Routes
app.use('/', healthRoutes)
app.use('/location', locationRoutes)
app.use('/location',pinRoutes)

// Error handling middleware
app.use(errorHandler)

export default app