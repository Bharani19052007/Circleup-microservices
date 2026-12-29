import 'dotenv/config'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import grpc from '@grpc/grpc-js'
import {
    AppError,
    RETRYABLE_GRPC_CODES,
    sleep,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    assertDistinctServiceKeys,
    resolveRetryConfig,
    getDeadlineMs,
    createTlsClientConfig,
    loadProtoFile,
    mapGrpcErrorToAppError,
    logGrpcClientEvent
} from '../utils/grpcUtils.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const SERVICE_DIR = path.resolve(__dirname, '../..')
const PROTO_PATH = fileURLToPath(
    new URL('../proto/group.proto', import.meta.url)
)

const grpcObject = loadProtoFile(PROTO_PATH)
const groupProto = grpcObject.circleup?.group?.v1

if (!groupProto?.GroupService?.service) {
    throw new Error('GroupService definition not found in group.proto')
}

let cachedClient = null
let cachedSignature = null

const getGroupClient = () => {
    if (process.env.GROUP_GRPC_TLS_ENABLED !== 'true') {
        throw new AppError(
            500,
            'GROUP_CONFIG_ERROR',
            'GROUP_GRPC_TLS_ENABLED must be set to true; Group gRPC requires TLS'
        )
    }

    const tlsConfig = createTlsClientConfig({
        host: process.env.GROUP_GRPC_HOST || 'group-service',
        port: process.env.GROUP_GRPC_PORT || '50052',
        caPathRaw: process.env.GROUP_GRPC_CA_PATH || './certs/circleup-ca.pem',
        baseDir: SERVICE_DIR,
        tlsServerName: process.env.GROUP_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: 'GROUP_CONFIG_ERROR'
    })

    if (cachedClient && cachedSignature === tlsConfig.signature) {
        return cachedClient
    }

    if (cachedClient) {
        cachedClient.close()
        cachedClient = null
        cachedSignature = null
    }

    cachedClient = new groupProto.GroupService(
        tlsConfig.address,
        tlsConfig.credentials,
        tlsConfig.clientOptions
    )
    cachedSignature = tlsConfig.signature
    return cachedClient
}

const invokeCheckMembershipOnce = (client, request, metadata, deadlineMs) => {
    return new Promise((resolve, reject) => {
        client.checkMembership(
            request,
            metadata,
            { deadline: new Date(Date.now() + deadlineMs) },
            (error, response) => (error ? reject(error) : resolve(response))
        )
    })
}

export const checkMembership = async (groupId, userId, token, options = {}) => {
    if (!isValidUuid(groupId)) {
        throw new AppError(400, 'INVALID_GROUP_ID', 'Invalid group ID')
    }

    if (!isValidUuid(userId)) {
        throw new AppError(400, 'INVALID_USER_ID', 'Invalid user ID')
    }

    if (typeof token !== 'string') {
        throw new AppError(401, 'USER_AUTH_REQUIRED', 'User JWT is required')
    }

    const rawToken = token.replace(/^Bearer\s+/i, '').trim()
    if (!rawToken) {
        throw new AppError(401, 'USER_AUTH_REQUIRED', 'User JWT is required')
    }

    const serviceName = (process.env.GRPC_SERVICE_NAME || 'location-service').trim()
    const serviceKey = process.env.LOCATION_SERVICE_GRPC_KEY?.trim()

    if (serviceName !== 'location-service' || !isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            'GROUP_CONFIG_ERROR',
            'Location-to-Group service credentials are missing or invalid'
        )
    }

    assertDistinctServiceKeys(
        [
            ['LOCATION_SERVICE_GRPC_KEY', serviceKey],
            ['AUTH_SERVICE_SECRET', process.env.AUTH_SERVICE_SECRET],
            ['GROUP_TO_LOCATION_GRPC_KEY', process.env.GROUP_TO_LOCATION_GRPC_KEY]
        ],
        (message) => new AppError(500, 'GROUP_CONFIG_ERROR', message)
    )

    const client = getGroupClient()
    const requestId = typeof options.requestId === 'string' && options.requestId.trim()
        ? options.requestId.trim()
        : null

    const metadata = new grpc.Metadata()
    metadata.set('x-service-name', serviceName)
    metadata.set('x-service-key', serviceKey)
    metadata.set('authorization', `Bearer ${rawToken}`)
    if (requestId) {
        metadata.set('x-request-id', requestId)
    }

    const request = {
        group_id: normalizeUuid(groupId),
        user_id: normalizeUuid(userId)
    }

    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.GROUP_GRPC_TIMEOUT_MS, 3000)
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options)

    let lastError = null
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now()
        try {
            const response = await invokeCheckMembershipOnce(client, request, metadata, deadlineMs)
            logGrpcClientEvent({
                service: 'location-service',
                targetService: 'group-service',
                requestId,
                rpcMethod: 'CheckMembership',
                grpcStatus: grpc.status.OK,
                attempt,
                startedAt
            })
            return response
        } catch (error) {
            lastError = error
            logGrpcClientEvent({
                service: 'location-service',
                targetService: 'group-service',
                requestId,
                rpcMethod: 'CheckMembership',
                grpcStatus: error?.code ?? 'ERROR',
                attempt,
                startedAt
            })

            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code)
            if (!shouldRetry) {
                throw mapGrpcErrorToAppError('Group', 'GROUP', error)
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt)
            }
        }
    }

    throw mapGrpcErrorToAppError('Group', 'GROUP', lastError)
}

export const closeGroupClient = () => {
    if (cachedClient) {
        cachedClient.close()
        cachedClient = null
        cachedSignature = null
    }
}
