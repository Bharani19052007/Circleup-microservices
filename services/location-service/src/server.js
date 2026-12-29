import 'dotenv/config'
import { createServer } from 'node:http'
import { once } from 'node:events'

import app from './app.js'
import { startLocationGrpcServer, stopLocationGrpcServer } from './grpc/location.server.js'
import { closeGroupClient } from './grpc/group.client.js'

const PORT = Number(process.env.PORT || 5000)
const HOST = '0.0.0.0'
const grpcEnabled = process.env.LOCATION_GRPC_ENABLED === 'true'

const httpServer = createServer(app)
let grpcStarted = false
let stopping = false

const stopRestServer = () => {
    if (!httpServer.listening) {
        return Promise.resolve()
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn('Forcing Location REST connections to close')
            httpServer.closeAllConnections()
        }, 10000)

        httpServer.close(() => {
            clearTimeout(timeout)
            console.log('Location REST server stopped')
            resolve()
        })
    })
}

const shutdown = async () => {
    if (stopping) {
        return
    }

    stopping = true
    console.log('Shutting down Location Service...')

    closeGroupClient()

    await Promise.all([
        stopRestServer(),
        grpcStarted ? stopLocationGrpcServer() : Promise.resolve()
    ])

    console.log('Location Service shutdown complete')
}

try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error('Invalid Location REST PORT configuration')
    }

    if (grpcEnabled) {
        await startLocationGrpcServer()
        grpcStarted = true
    } else {
        console.log('Location gRPC server disabled')
    }

    httpServer.listen(PORT, HOST)
    await once(httpServer, 'listening')
    console.log(`Location REST server running on ${HOST}:${PORT}`)

    httpServer.on('error', (error) => {
        console.error('Location REST server error:', error.message)
        process.exitCode = 1
        void shutdown()
    })

    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
} catch (error) {
    console.error('Location service startup failed:', error.message)
    process.exitCode = 1
    await shutdown()
    process.exit(1)
}
