import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import grpc from '@grpc/grpc-js'

import supabase from '../config/supabase.js'
import { checkMembership as defaultCheckMembership } from './group.client.js'
import * as locationService from '../services/location.service.js'
import * as pinService from '../services/pin.service.js'
import {
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    verifyHex64Key,
    assertDistinctServiceKeys,
    loadProtoFile,
    logGrpcServerEvent
} from '../utils/grpcUtils.js'

const PROTO_PATH = fileURLToPath(
    new URL('../proto/location.proto', import.meta.url)
)

const grpcObject = loadProtoFile(PROTO_PATH)
const locationProto = grpcObject.circleup?.location?.v1

if (!locationProto?.LocationService?.service) {
    throw new Error('LocationService definition not found in location.proto')
}

const getMetadataValue = (call, key) => {
    const values = call?.metadata?.get?.(key)
    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string') {
        return null
    }
    return values[0].trim()
}

const invalidArgument = (callback, message) => {
    return callback({
        code: grpc.status.INVALID_ARGUMENT,
        message
    })
}

const validateLocationGrpcConfig = (env = process.env) => {
    const host = (env.LOCATION_GRPC_HOST || '0.0.0.0').trim()
    const port = Number(env.LOCATION_GRPC_PORT ?? 50053)
    const minPort = ((env.NODE_ENV ?? process.env.NODE_ENV) || '').trim().toLowerCase() === 'test' ? 0 : 1

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error('Invalid LOCATION_GRPC_PORT configuration')
    }

    const authSecret = env.AUTH_SERVICE_SECRET?.trim()
    const groupKey = env.GROUP_TO_LOCATION_GRPC_KEY?.trim()

    if (!isValidHex64Key(authSecret)) {
        throw new Error('AUTH_SERVICE_SECRET is missing or must be a valid 64-character hex key')
    }

    if (!isValidHex64Key(groupKey)) {
        throw new Error('GROUP_TO_LOCATION_GRPC_KEY is missing or must be a valid 64-character hex key')
    }

    assertDistinctServiceKeys([
        ['AUTH_SERVICE_SECRET', authSecret],
        ['GROUP_TO_LOCATION_GRPC_KEY', groupKey],
        ['LOCATION_SERVICE_GRPC_KEY', env.LOCATION_SERVICE_GRPC_KEY]
    ])

    const keyPath = env.LOCATION_GRPC_KEY_PATH?.trim()
    const certPath = env.LOCATION_GRPC_CERT_PATH?.trim()

    if (!keyPath || !certPath) {
        throw new Error('Location gRPC TLS certificate configuration is missing')
    }

    if (!fs.existsSync(certPath)) {
        throw new Error(`Location gRPC TLS certificate file not found: ${certPath}`)
    }

    if (!fs.existsSync(keyPath)) {
        throw new Error(`Location gRPC TLS private key file not found: ${keyPath}`)
    }

    return { host, port, certPath, keyPath }
}

const createLocationHandlers = (deps = {}) => {
    const env = deps.env ?? process.env
    const authClient = deps.authClient ?? supabase
    const checkGroupMembership = deps.checkMembership ?? defaultCheckMembership
    const svc = {
        stopUserLocationSharing: deps.stopUserLocationSharing ?? locationService.stopUserLocationSharing,
        deleteGroupLocationData: deps.deleteGroupLocationData ?? locationService.deleteGroupLocationData,
        stopMemberLocation: deps.stopMemberLocation ?? locationService.stopMemberLocation,
        getGroupLiveLocations: deps.getGroupLiveLocations ?? locationService.getGroupLiveLocations,
        getGroupPins: deps.getGroupPins ?? pinService.getGroupPins
    }

    const wrapMethod = (methodName, handler) => (call, callback) => {
        const startedAt = Date.now()
        const requestId = getMetadataValue(call, 'x-request-id') || randomUUID()
        const callerService = getMetadataValue(call, 'x-service-name') || 'unknown'
        const rpcMethod = call?.getPath?.() || methodName

        if (call && typeof call === 'object') {
            call.requestId = requestId
        }

        const loggedCallback = (error, response) => {
            logGrpcServerEvent({
                service: 'location-service',
                callerService,
                rpcMethod,
                requestId,
                grpcStatus: error?.code ?? grpc.status.OK,
                startedAt
            })
            return callback(error, response)
        }

        return handler(call, loggedCallback)
    }

    const serviceError = (call, allowedName) => {
        const name = getMetadataValue(call, 'x-service-name')
        const key = getMetadataValue(call, 'x-service-key')
        const expected = name === 'group-service' ? env.GROUP_TO_LOCATION_GRPC_KEY
            : name === 'auth-user-service' ? env.AUTH_SERVICE_SECRET : null
        if (!expected || !verifyHex64Key(key, expected)) {
            return { code: grpc.status.UNAUTHENTICATED, message: 'Invalid service credentials' }
        }
        if (name !== allowedName) {
            return { code: grpc.status.PERMISSION_DENIED, message: 'Service is not allowed to call this method' }
        }
        return null
    }

    const runOperation = async (callback, operation) => {
        try {
            const response = await operation()
            return callback(null, response)
        } catch (error) {
            console.error('Location gRPC operation failed:', error?.code || error?.name || 'INTERNAL')
            return callback({
                code: grpc.status.INTERNAL,
                message: 'Location operation failed'
            })
        }
    }

    const authorizeGroupRead = async (call) => {
        const denied = serviceError(call, 'group-service')
        if (denied) throw denied

        const { group_id, user_id } = call.request ?? {}
        if (!isValidUuid(group_id) || !isValidUuid(user_id)) {
            throw {
                code: grpc.status.INVALID_ARGUMENT,
                message: 'Invalid group ID or user ID'
            }
        }

        const headers = call?.metadata?.get?.('authorization') || []
        if (headers.length !== 1 || typeof headers[0] !== 'string' || !headers[0].startsWith('Bearer ')) {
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

        const { data, error } = await authClient.auth.getUser(token)
        if (error || !data?.user) {
            throw {
                code: grpc.status.UNAUTHENTICATED,
                message: 'Invalid or expired JWT'
            }
        }

        if (normalizeUuid(data.user.id) !== normalizeUuid(user_id)) {
            throw {
                code: grpc.status.PERMISSION_DENIED,
                message: 'User identity mismatch'
            }
        }

        const membership = await checkGroupMembership(
            normalizeUuid(group_id),
            normalizeUuid(user_id),
            token,
            { requestId: call.requestId }
        )

        if (membership?.is_member !== true) {
            throw {
                code: grpc.status.PERMISSION_DENIED,
                message: 'User is not a group member'
            }
        }

        return { groupId: normalizeUuid(group_id), userId: normalizeUuid(user_id) }
    }

    const runGroupRead = async (call, callback, operation) => {
        try {
            const ctx = await authorizeGroupRead(call)
            const response = await operation(ctx)
            return callback(null, response)
        } catch (error) {
            const allowedCodes = [
                grpc.status.UNAUTHENTICATED,
                grpc.status.PERMISSION_DENIED,
                grpc.status.INVALID_ARGUMENT,
                grpc.status.UNAVAILABLE,
                grpc.status.DEADLINE_EXCEEDED
            ]

            const code = error?.details?.grpcCode ?? error?.code
            if (allowedCodes.includes(code)) {
                return callback({
                    code,
                    message: 'Group read request rejected'
                })
            }

            console.error('Group read operation failed:', code || 'INTERNAL')
            return callback({
                code: grpc.status.INTERNAL,
                message: 'Unable to retrieve group data'
            })
        }
    }

    return {
        stopUserLocationSharing: wrapMethod('StopUserLocationSharing', (call, callback) => {
            const denied = serviceError(call, 'auth-user-service')
            if (denied) return callback(denied)

            const { user_id, scope, reason, session_id } = call.request ?? {}
            if (!isValidUuid(user_id)) {
                return invalidArgument(callback, 'Invalid user ID')
            }

            if (scope !== 'ALL_SESSIONS' || session_id) {
                return invalidArgument(callback, 'Only ALL_SESSIONS is currently supported')
            }

            if (!['LOGOUT', 'ACCOUNT_DELETION', 'ACCOUNT_SUSPENSION'].includes(reason)) {
                return invalidArgument(callback, 'Invalid reason')
            }

            return runOperation(callback, () => svc.stopUserLocationSharing(normalizeUuid(user_id), reason))
        }),

        deleteGroupLocationData: wrapMethod('DeleteGroupLocationData', (call, callback) => {
            const denied = serviceError(call, 'group-service')
            if (denied) return callback(denied)

            const { group_id } = call.request ?? {}
            if (!isValidUuid(group_id)) {
                return invalidArgument(callback, 'Invalid group ID')
            }

            return runOperation(callback, () => svc.deleteGroupLocationData(normalizeUuid(group_id)))
        }),

        stopMemberLocation: wrapMethod('StopMemberLocation', (call, callback) => {
            const denied = serviceError(call, 'group-service')
            if (denied) return callback(denied)

            const enforceGeneration =
                ((env.LOCATION_ENFORCE_MEMBERSHIP_GENERATION ?? '').trim().toLowerCase() === 'true')
            const { group_id, user_id, membership_id } = call.request ?? {}
            if (!isValidUuid(group_id) || !isValidUuid(user_id)) {
                return invalidArgument(callback, 'Invalid group ID or user ID')
            }

            let normalizedMembershipId = null
            if (membership_id !== undefined && membership_id !== null && membership_id !== '') {
                if (!isValidUuid(membership_id)) {
                    return invalidArgument(callback, 'Invalid membership ID')
                }
                normalizedMembershipId = normalizeUuid(membership_id)
            } else if (enforceGeneration) {
                return invalidArgument(callback, 'Membership generation ID is required')
            }

            const options = {}
            if (normalizedMembershipId !== null) {
                options.membershipId = normalizedMembershipId
            }
            if (enforceGeneration) {
                options.enforceGeneration = true
            }
            if (typeof deps.membershipGuard === 'function') {
                options.membershipGuard = deps.membershipGuard
            }

            return runOperation(callback, () =>
                Object.keys(options).length > 0
                    ? svc.stopMemberLocation(normalizeUuid(group_id), normalizeUuid(user_id), options)
                    : svc.stopMemberLocation(normalizeUuid(group_id), normalizeUuid(user_id))
            )
        }),

        getGroupLiveLocations: wrapMethod('GetGroupLiveLocations', (call, callback) => {
            return runGroupRead(call, callback, async ({ groupId }) => {
                const locations = await svc.getGroupLiveLocations(groupId)
                return { locations }
            })
        }),

        getGroupPins: wrapMethod('GetGroupPins', (call, callback) => {
            return runGroupRead(call, callback, async ({ groupId }) => {
                const pins = await svc.getGroupPins(groupId)
                return { pins }
            })
        })
    }
}

const createLocationGrpcServer = (deps = {}) => {
    const server = new grpc.Server({
        'grpc.max_receive_message_length': 4 * 1024 * 1024,
        'grpc.max_send_message_length': 4 * 1024 * 1024
    })
    const handlers = createLocationHandlers(deps)
    server.addService(locationProto.LocationService.service, handlers)
    return server
}

let defaultServer = null

export const startLocationGrpcServer = async (options = {}) => {
    const env = options.env ?? process.env
    const { host, port, certPath, keyPath } = validateLocationGrpcConfig(env)
    const server = options.server ?? (defaultServer ??= createLocationGrpcServer({ env, ...options.deps }))

    const privateKey = fs.readFileSync(keyPath)
    const certificate = fs.readFileSync(certPath)

    const credentials = grpc.ServerCredentials.createSsl(
        null,
        [{ private_key: privateKey, cert_chain: certificate }],
        false
    )

    const boundPort = await new Promise((resolve, reject) => {
        server.bindAsync(
            `${host}:${port}`,
            credentials,
            (error, actualPort) => {
                if (error) return reject(error)
                resolve(actualPort)
            }
        )
    })

    console.log(`Location gRPC TLS server running on ${host}:${boundPort}`)
    return { server, port: boundPort }
}

export const stopLocationGrpcServer = (targetServer = defaultServer) => {
    if (!targetServer) {
        return Promise.resolve()
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn('Forcing Location gRPC server shutdown')
            targetServer.forceShutdown()
            if (targetServer === defaultServer) {
                defaultServer = null
            }
            resolve()
        }, 10000)

        targetServer.tryShutdown(() => {
            clearTimeout(timeout)
            if (targetServer === defaultServer) {
                defaultServer = null
            }
            console.log('Location gRPC server stopped')
            resolve()
        })
    })
}

export {
    locationProto,
    validateLocationGrpcConfig,
    createLocationHandlers,
    createLocationGrpcServer
}
