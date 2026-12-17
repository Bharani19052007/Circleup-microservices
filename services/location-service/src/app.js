import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import healthRoutes from './routes/health.routes.js'
import livelocation from './routes/location.routes.js'

const app = express()

app.use(helmet())
app.use(cors())
app.use(express.json())

app.use('/', healthRoutes)

app.get('/', (req, res) => {
    res.status(200).json({
        message: 'CircleUp Location Service is running'
    })
})

app.use('/',livelocation)

export default app;