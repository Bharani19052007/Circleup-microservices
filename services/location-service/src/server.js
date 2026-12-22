import 'dotenv/config'
import app from './app.js'
import { startLocationGrpcServer } from './grpc/location.server.js'

const PORT = Number(process.env.PORT || 5000)

if (process.env.LOCATION_GRPC_ENABLED === 'true') {
    await startLocationGrpcServer()
}

app.listen(PORT, () => {
    console.log(`Server is running on ${PORT}`)
})

