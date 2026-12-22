
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { timingSafeEqual } from 'node:crypto'

import supabase from '../config/supabase.js'
import { checkMembership } from './group.client.js'

import {
    stopUserLocationSharing,
    deleteGroupLocationData,
    stopMemberLocation,
    getGroupLiveLocations
} from '../services/location.service.js'

import { getGroupPins } from '../services/pin.service.js'

// Load proto file
const PROTO_PATH = fileURLToPath(
    new URL('../proto/location.proto', import.meta.url)
)

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    enums: String,
    defaults: true
})

const locationProto = grpc.loadPackageDefinition(
    packageDefinition
).circleup.location.v1

// Validate UUID
const isValidUUID = (value) => {
    return typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

// Verify service key securely
const verifyServiceKey = (receivedKey, expectedKey) => {
    if (typeof receivedKey !== 'string' || !expectedKey) {
        return false
    }

    const received = Buffer.from(receivedKey)
    const expected = Buffer.from(expectedKey)

    return received.length === expected.length &&
        timingSafeEqual(received, expected)
}

// Authenticate calling service
const authenticateService = (call, serviceName, expectedKey) => {
    const names = call.metadata.get('x-service-name')
    const keys = call.metadata.get('x-service-key')

    return names.length === 1 &&
        names[0] === serviceName &&
        keys.length === 1 &&
        verifyServiceKey(keys[0], expectedKey)
}

// Authentication error
const unauthorized = (callback) => {
    return callback({
        code: grpc.status.UNAUTHENTICATED,
        message: 'Invalid service credentials'
    })
}

// Validation error
const invalidArgument = (callback, message) => {
    return callback({
        code: grpc.status.INVALID_ARGUMENT,
        message
    })
}

// Execute cleanup operations
const runOperation = async (callback, operation) => {
    try {
        const response = await operation()

        return callback(null, response)

    } catch (error) {
        console.error('Location gRPC operation failed')

        return callback({
            code: grpc.status.INTERNAL,
            message: 'Location operation failed'
        })
    }
}

// Auth Service — Stop user location sharing
const stopSharing = async (call, callback) => {
    if (!authenticateService(
        call,
        'auth-user-service',
        process.env.AUTH_SERVICE_SECRET
    )) {
        return unauthorized(callback)
    }

    const { user_id, scope, reason, session_id } = call.request

    if (!isValidUUID(user_id)) {
        return invalidArgument(callback, 'Invalid user ID')
    }

    if (scope !== 'ALL_SESSIONS' || session_id) {
        return invalidArgument(
            callback,
            'Only ALL_SESSIONS is currently supported'
        )
    }

    if (![
        'LOGOUT',
        'ACCOUNT_DELETION',
        'ACCOUNT_SUSPENSION'
    ].includes(reason)) {
        return invalidArgument(callback, 'Invalid reason')
    }

    return runOperation(
        callback,
        () => stopUserLocationSharing(user_id)
    )
}

// Group Service — Delete group location data
const deleteGroupData = async (call, callback) => {
    if (!authenticateService(
        call,
        'group-service',
        process.env.GROUP_TO_LOCATION_GRPC_KEY
    )) {
        return unauthorized(callback)
    }

    const { group_id } = call.request

    if (!isValidUUID(group_id)) {
        return invalidArgument(callback, 'Invalid group ID')
    }

    return runOperation(
        callback,
        () => deleteGroupLocationData(group_id)
    )
}

// Group Service — Stop member location sharing
const stopMember = async (call, callback) => {
    if (!authenticateService(
        call,
        'group-service',
        process.env.GROUP_TO_LOCATION_GRPC_KEY
    )) {
        return unauthorized(callback)
    }

    const { group_id, user_id } = call.request

    if (!isValidUUID(group_id) || !isValidUUID(user_id)) {
        return invalidArgument(
            callback,
            'Invalid group ID or user ID'
        )
    }

    return runOperation(
        callback,
        () => stopMemberLocation(group_id, user_id)
    )
}

// Authenticate and authorize group read requests
const authorizeGroupRead = async (call) => {
    // Verify Group Service credentials
    if (!authenticateService(
        call,
        'group-service',
        process.env.GROUP_TO_LOCATION_GRPC_KEY
    )) {
        throw {
            code: grpc.status.UNAUTHENTICATED,
            message: 'Invalid service credentials'
        }
    }

    const { group_id, user_id } = call.request

    // Validate request IDs
    if (!isValidUUID(group_id) || !isValidUUID(user_id)) {
        throw {
            code: grpc.status.INVALID_ARGUMENT,
            message: 'Invalid group ID or user ID'
        }
    }

    // Extract user JWT
    const headers = call.metadata.get('authorization')

    if (
        headers.length !== 1 ||
        typeof headers[0] !== 'string' ||
        !headers[0].startsWith('Bearer ')
    ) {
        throw {
            code: grpc.status.UNAUTHENTICATED,
            message: 'User JWT is required'
        }
    }

    const token = headers[0].slice(7).trim()

    if (!token) {
        throw {
            code: grpc.status.UNAUTHENTICATED,
            message: 'User JWT is required'
        }
    }

    // Verify JWT using Supabase Auth
    const { data, error } = await supabase.auth.getUser(token)

    if (error || !data?.user) {
        throw {
            code: grpc.status.UNAUTHENTICATED,
            message: 'Invalid or expired JWT'
        }
    }

    // Verify user identity
    if (data.user.id !== user_id) {
        throw {
            code: grpc.status.PERMISSION_DENIED,
            message: 'User identity mismatch'
        }
    }

    // Verify membership through Group Service
    const membership = await checkMembership(
        group_id,
        user_id,
        token
    )

    if (membership?.is_member !== true) {
        throw {
            code: grpc.status.PERMISSION_DENIED,
            message: 'User is not a group member'
        }
    }
}

// Execute authorized read operations
const runGroupRead = async (call, callback, operation) => {
    try {
        await authorizeGroupRead(call)

        const response = await operation()

        return callback(null, response)

    } catch (error) {
        const allowedCodes = [
            grpc.status.UNAUTHENTICATED,
            grpc.status.PERMISSION_DENIED,
            grpc.status.INVALID_ARGUMENT
        ]

        if (allowedCodes.includes(error.code)) {
            return callback({
                code: error.code,
                message: 'Group read request rejected'
            })
        }

        console.error('Group read operation failed')

        return callback({
            code: grpc.status.INTERNAL,
            message: 'Unable to retrieve group data'
        })
    }
}

// Group Service — Get active live locations
const readLiveLocations = (call, callback) => {
    return runGroupRead(call, callback, async () => {
        const locations = await getGroupLiveLocations(
            call.request.group_id
        )

        return { locations }
    })
}

// Group Service — Get saved location pins
const readGroupPins = (call, callback) => {
    return runGroupRead(call, callback, async () => {
        const pins = await getGroupPins(
            call.request.group_id
        )

        return { pins }
    })
}

// Start the gRPC server
export const startLocationGrpcServer = async () => {
    const port = Number(
        process.env.LOCATION_GRPC_PORT || 50053
    )

    // Check service authentication keys
    if (
        !process.env.AUTH_SERVICE_SECRET &&
        !process.env.GROUP_TO_LOCATION_GRPC_KEY
    ) {
        throw new Error('Service authentication keys are missing')
    }

    // Load TLS private key
    const privateKey = readFileSync(
        process.env.LOCATION_GRPC_KEY_PATH
    )

    // Load signed TLS certificate
    const certificate = readFileSync(
        process.env.LOCATION_GRPC_CERT_PATH
    )

    // Configure one-way TLS
    const credentials = grpc.ServerCredentials.createSsl(
        null,
        [{
            private_key: privateKey,
            cert_chain: certificate
        }],
        false
    )

    const server = new grpc.Server()

    // Register all gRPC handlers
    server.addService(
        locationProto.LocationService.service,
        {
            stopUserLocationSharing: stopSharing,
            deleteGroupLocationData: deleteGroupData,
            stopMemberLocation: stopMember,
            getGroupLiveLocations: readLiveLocations,
            getGroupPins: readGroupPins
        }
    )

    // Bind gRPC server
    return new Promise((resolve, reject) => {
        server.bindAsync(
            `0.0.0.0:${port}`,
            credentials,
            (error, boundPort) => {
                if (error) return reject(error)

                console.log(
                    `Location gRPC server running on ${boundPort}`
                )

                resolve(server)
            }
        )
    })
}
