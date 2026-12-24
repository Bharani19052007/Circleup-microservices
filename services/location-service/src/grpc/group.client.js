import 'dotenv/config'
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { validateServiceKey } from './service-auth.js'

const PROTO_PATH = fileURLToPath(
    new URL('../proto/group.proto', import.meta.url)
)

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
})

const groupProto = grpc.loadPackageDefinition(packageDefinition)

const GroupService = groupProto.circleup.group.v1.GroupService

const host = process.env.GROUP_GRPC_HOST
const port = process.env.GROUP_GRPC_PORT

let groupClient

const getGroupClient = () => {
    if (groupClient) {
        return groupClient
    }

    if (!host || !port) {
        throw new Error('Group Service address is missing')
    }

    if (process.env.GROUP_GRPC_TLS_ENABLED !== 'true') {
        throw new Error('TLS must be enabled')
    }

    const caCertificate = readFileSync(
        process.env.GROUP_GRPC_CA_PATH
    )

    const credentials = grpc.credentials.createSsl(
        caCertificate
    )

    const address = `${host}:${port}`

    groupClient = new GroupService(address, credentials)

    return groupClient
}

export const checkMembership = async (groupId, userId, token) => {
    const serviceName = process.env.GRPC_SERVICE_NAME
    const serviceKey = process.env.LOCATION_SERVICE_GRPC_KEY

    if (serviceName !== 'location-service') {
        throw new Error('GRPC_SERVICE_NAME must be location-service')
    }

    validateServiceKey(serviceKey, 'LOCATION_SERVICE_GRPC_KEY')

    if (!token || !userId || !groupId) {
        throw new Error('Membership request details are missing')
    }

    const client = getGroupClient()

    const metadata = new grpc.Metadata()

    metadata.set('x-service-name', serviceName)
    metadata.set('x-service-key', serviceKey)
    metadata.set('authorization', `Bearer ${token}`)

    return new Promise((resolve, reject) => {
        client.checkMembership(
            {
                group_id: groupId,
                user_id: userId
            },
            metadata,
            {
                deadline: new Date(Date.now() + 3000)
            },
            (error, response) => {
                if (error) {
                    return reject(error)
                }

                resolve(response)
            }
        )
    })
}